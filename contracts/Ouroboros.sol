// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title Ouroboros
/// @notice 10,000 self-proving seals. A browser (or any solver) searches for a
///         nonce whose embryo/DNA/echo clears the live wick; the first
///         confirmed mint keeps the seal and moves the challenge.
/// @dev Toll is enforced on-chain: cents from minted count + heat, converted
///      to wei with a Chainlink ETH/USD feed. Only the required wei is split
///      (40% Loop / remainder treasury); excess within 5% tolerance is
///      refunded or credited to `claimable`. Holding a seal pays nothing.
///      There is no token, no owner, no pause, no upgrade, no admin withdraw.
///      The Loop: 20 cohorts of 500. Anchored windows from the 500th mint:
///      proposals 3 days, voting next 5 days, tally, 2-day timelock, then
///      anyone may release. Failed rounds roll forward to a loop still
///      accumulating or in its proposal window, else strand; Loop 20 retries
///      with fresh proposals. A winner that rejects ETH is credited to
///      `claimable` instead of bricking the payout.
contract Ouroboros is ERC721, ReentrancyGuard {
    uint256 public constant MAX_SUPPLY = 10_000;
    uint256 public constant GENERATION_SIZE = 2_000;
    uint256 public constant COHORT = 500;
    uint256 public constant LOOP_COUNT = 20;
    uint256 public constant MOTES_PER_BIT = 8;
    uint256 public constant OPENING_MOTES = 128;
    uint256 public constant CEILING_MOTES = 160;
    uint256 public constant BEDROCK_MOTES = 112;
    uint256 public constant RISE_MOTES = 5;
    uint256 public constant COOL_EVERY = 8;
    uint256 public constant STILL_AFTER = 120;
    uint256 public constant MAX_HEARTH_SINK = 10;
    uint256 public constant LOOP_BPS = 4_000;
    uint256 public constant BPS = 10_000;
    uint256 public constant PROPOSE_WINDOW = 3 days;
    uint256 public constant VOTE_WINDOW = 5 days;
    uint256 public constant TIMELOCK_WINDOW = 2 days;
    uint256 public constant MIN_VOTERS = 3;
    uint256 public constant MAX_PRICE_AGE = 25 hours;
    /// @notice Sanity bounds for the ETH/USD answer, in whole USD. Guards
    ///         against a misconfigured or broken feed pricing the toll at
    ///         dust (or at a fortune). Wide enough for any plausible ETH.
    uint256 public constant MIN_ETH_PRICE_USD = 1;
    uint256 public constant MAX_ETH_PRICE_USD = 10_000_000;
    /// @notice Gas forwarded to push payments inside mint (treasury share,
    ///         excess refund). A receiver that burns more than this, or
    ///         reverts, is credited to `claimable` instead of griefing the
    ///         minter's gas or bricking the mint.
    uint256 public constant PUSH_GAS = 200_000;

    address public immutable treasury;
    AggregatorV3Interface public immutable priceFeed;

    uint8 internal constant ACCUMULATING = 0;
    uint8 internal constant PROPOSAL = 1;
    uint8 internal constant VOTING = 2;
    uint8 internal constant TIMELOCK = 3;
    uint8 internal constant RELEASED = 4;
    uint8 internal constant ROLLED = 5;

    /// @notice Loop wei currently held by this contract (incl. stranded).
    uint256 public loopVault;
    uint256 public nextId = 1;
    bytes32 public challenge;
    uint256 public anchorMotes = OPENING_MOTES;
    uint256 public lastMintAt;
    uint256 public mintedCount;
    uint256 public stranded;

    mapping(bytes32 => bool) public dnaSeen;
    mapping(uint256 => bytes32) public dnaOf;
    mapping(uint256 => address) public discovererOf;
    mapping(uint256 => uint8) public difficultyOf;
    mapping(address => uint256) public claimable;
    /// @notice Bitmask of loops whose payout sits in an account's claimable,
    ///         so withdrawClaim can clear their claimablePending flags.
    mapping(address => uint256) internal _claimableLoops;
    /// @notice Sum of all outstanding `claimable` credits. Invariant:
    ///         address(this).balance >= loopVault + totalClaimable
    ///         (forced ETH can only add surplus).
    uint256 public totalClaimable;

    struct Loop {
        uint256 balance;
        uint256 eligible;
        uint256 payout;
        uint256 participating;
        uint64 deadline;
        uint64 openedAt;
        uint64 releasedAt;
        uint32 proposalCount;
        uint32 roundProposalStart;
        uint32 voterCount;
        uint32 winnerId;
        uint64 releaseBlock;
        uint16 round;
        uint8 phase;
        bool snap;
        bool claimablePending;
        address winner;
    }

    struct Proposal {
        address proposer;
        address recipient;
        uint64 createdAt;
        uint16 round;
        uint8 category;
        bool accepted;
        string title;
        string description;
        string url;
    }

    mapping(uint256 => Loop) internal _loops;
    mapping(uint256 => mapping(address => uint256)) public weightOf;
    mapping(uint256 => mapping(uint16 => mapping(uint256 => uint256))) public roundVotes;
    mapping(uint256 => mapping(uint16 => mapping(address => bool))) private _voted;
    mapping(uint256 => mapping(uint16 => mapping(address => bool))) private _proposed;
    mapping(uint256 => mapping(uint256 => Proposal)) private _proposals;

    error ZeroAddress();
    error SoldOut();
    error InvalidProof();
    error DuplicateDna();
    error NotMinted();
    error BadDifficulty(uint8 bits);
    error BadPhase();
    error TooEarly();
    error Ineligible();
    error AlreadyProposed();
    error AlreadyVoted();
    error NotRecipient();
    error NotAccepted();
    error BadProposal();
    error BadLoop();
    error NoWinner();
    error PayFailed();
    error TollRequired(uint256 requiredWei);
    error TollTooHigh(uint256 maxWei);
    error FreeSealNoValue();
    error StalePrice();
    error BadPrice();
    error NothingToClaim();
    error DirectPayment();

    event SealMinted(
        uint256 indexed tokenId,
        address indexed finder,
        bytes32 dna,
        uint64 nonce,
        uint256 loopWei,
        uint256 devWei
    );
    event LoopOpened(uint256 indexed loopId, uint256 balance, uint64 proposeDeadline);
    event ProposalCreated(
        uint256 indexed loopId,
        uint256 indexed proposalId,
        address indexed proposer,
        address recipient,
        uint8 category,
        string title,
        string description,
        string url
    );
    event ProposalAccepted(uint256 indexed loopId, uint256 indexed proposalId, address indexed recipient);
    event VoteCast(
        uint256 indexed loopId,
        uint256 indexed proposalId,
        address indexed voter,
        uint256 weight,
        uint16 round
    );
    event VotingOpened(uint256 indexed loopId, uint64 voteDeadline, uint16 round);
    event LoopLocked(
        uint256 indexed loopId,
        uint256 indexed proposalId,
        address winner,
        uint256 amount,
        uint64 releaseAfter,
        uint256 participating,
        uint32 voters
    );
    event RoundClosed(uint256 indexed loopId, uint16 round, uint256 participating, uint32 voters);
    event LoopRolled(uint256 indexed loopId, uint256 amount, uint256 indexed targetLoop);
    event LoopRetry(uint256 indexed loopId, uint16 round, uint64 proposeDeadline, uint256 balance);
    event LoopReleased(
        uint256 indexed loopId,
        address indexed recipient,
        uint256 amount,
        address indexed caller,
        uint256 releaseBlock
    );
    event LoopClaimable(uint256 indexed loopId, address indexed recipient, uint256 amount);
    event Stranded(uint256 indexed fromLoop, uint256 amount);
    event TollRefunded(address indexed sender, uint256 amount);
    event ClaimCredited(address indexed account, uint256 amount);
    event ClaimWithdrawn(address indexed account, uint256 amount);

    constructor(address treasury_, address priceFeed_) ERC721("Ouroboros", "OURO") {
        if (treasury_ == address(0) || priceFeed_ == address(0)) revert ZeroAddress();
        // Treasury == this contract would trap the dev share: push payments
        // to self hit receive() and the claimable credit could never be
        // withdrawn (the contract cannot call itself).
        if (treasury_ == address(this) || treasury_ == priceFeed_) revert ZeroAddress();
        treasury = treasury_;
        priceFeed = AggregatorV3Interface(priceFeed_);
        challenge = _challengeFor(1, bytes32(0), 0, 0);
        // Probe the feed now so a wrong/stale/broken feed fails deployment
        // instead of bricking paid mints after the free seals. There is no
        // admin path to fix a bad feed later.
        _centsToWei(100);
    }

    /// @notice Plain ETH is never credited to a loop; refuse it outright.
    receive() external payable {
        revert DirectPayment();
    }

    function head()
        external
        view
        returns (uint256 id, bytes32 openChallenge, uint256 motes, uint256 mintedAt, uint256 minted)
    {
        return (nextId, challenge, anchorMotes, lastMintAt, mintedCount);
    }

    function generationOf(uint256 tokenId) public pure returns (uint16) {
        if (tokenId == 0 || tokenId > MAX_SUPPLY) revert NotMinted();
        return uint16(((tokenId - 1) / GENERATION_SIZE) + 1);
    }

    function loopIdOf(uint256 tokenId) public pure returns (uint256) {
        if (tokenId == 0 || tokenId > MAX_SUPPLY) revert NotMinted();
        return ((tokenId - 1) / COHORT) + 1;
    }

    // ---------------------------------------------------------------- toll

    /// @notice Toll in cents: first 20 free, then 1 cent per 20 minted,
    ///         heat can only raise it. round(ash * motes / 128), half up.
    function tollCents(uint256 minted, uint256 motes) public pure returns (uint256) {
        uint256 ash = minted / 20;
        if (ash == 0) return 0;
        uint256 scaled = (ash * motes + OPENING_MOTES / 2) / OPENING_MOTES;
        return scaled < ash ? ash : scaled;
    }

    /// @notice Current toll quote. Free seals never read the price feed.
    function quoteToll()
        public
        view
        returns (uint256 cents, uint256 requiredWei, uint256 motes, uint256 bits)
    {
        motes = _liveMotes(block.timestamp);
        bits = (motes + MOTES_PER_BIT - 1) / MOTES_PER_BIT;
        cents = tollCents(mintedCount, motes);
        requiredWei = cents == 0 ? 0 : _centsToWei(cents);
    }

    function _centsToWei(uint256 cents) internal view returns (uint256) {
        (uint80 roundId, int256 answer,, uint256 updatedAt, uint80 answeredInRound) =
            priceFeed.latestRoundData();
        if (answer <= 0) revert BadPrice();
        if (updatedAt == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > MAX_PRICE_AGE) {
            revert StalePrice();
        }
        if (answeredInRound < roundId) revert StalePrice();
        uint8 feedDecimals = priceFeed.decimals();
        if (feedDecimals > 36) revert BadPrice();
        uint256 scale = 10 ** uint256(feedDecimals);
        if (uint256(answer) < MIN_ETH_PRICE_USD * scale) revert BadPrice();
        if (uint256(answer) > MAX_ETH_PRICE_USD * scale) revert BadPrice();
        // ceil(cents/100 USD in wei) = ceil(cents * 10^(18+dec) / (100 * answer))
        uint256 numerator = cents * (10 ** (18 + uint256(feedDecimals)));
        uint256 denominator = 100 * uint256(answer);
        return (numerator + denominator - 1) / denominator;
    }

    // ---------------------------------------------------------------- mint

    function mint(uint64 nonce) external payable nonReentrant {
        uint256 id = nextId;
        if (id > MAX_SUPPLY) revert SoldOut();
        uint16 generation = generationOf(id);
        uint256 motes = _liveMotes(block.timestamp);
        uint8 bits = uint8((motes + MOTES_PER_BIT - 1) / MOTES_PER_BIT);
        (bytes32 dna, bytes32 echo) = _derive(challenge, id, generation, nonce);
        if (!_clears(echo, bits)) revert InvalidProof();
        if (dnaSeen[dna]) revert DuplicateDna();

        uint256 cents = tollCents(mintedCount, motes);
        uint256 requiredWei;
        if (cents == 0) {
            if (msg.value != 0) revert FreeSealNoValue();
        } else {
            requiredWei = _centsToWei(cents);
            if (msg.value < requiredWei) revert TollRequired(requiredWei);
            uint256 maxWei = requiredWei + requiredWei / 20 + 1000;
            if (msg.value > maxWei) revert TollTooHigh(maxWei);
        }
        uint256 loopWei = (requiredWei * LOOP_BPS) / BPS;
        uint256 devWei = requiredWei - loopWei;
        uint256 excess = msg.value - requiredWei;

        // Effects first; external calls (treasury, refund) happen last and
        // fall back to claimable credits instead of bricking the mint.
        dnaSeen[dna] = true;
        dnaOf[id] = dna;
        discovererOf[id] = msg.sender;
        difficultyOf[id] = bits;

        uint16 zeros = _leadingZeros(uint256(echo));
        if (id == MAX_SUPPLY) {
            nextId = MAX_SUPPLY + 1;
        } else {
            nextId = id + 1;
            challenge = _challengeFor(id + 1, dna, nonce, generation);
        }
        uint256 extra = uint256(zeros) - bits;
        uint256 damp = extra >= RISE_MOTES ? RISE_MOTES - 1 : extra;
        uint256 lifted = motes + (RISE_MOTES - damp);
        if (id < MAX_SUPPLY) {
            uint256 floorNext = _hearth(generationOf(id + 1));
            if (lifted < floorNext) lifted = floorNext;
        }
        if (lifted > CEILING_MOTES) lifted = CEILING_MOTES;
        anchorMotes = lifted;
        lastMintAt = block.timestamp;
        mintedCount = id;

        uint256 cohort = ((id - 1) / COHORT) + 1;
        Loop storage loop = _loops[cohort];
        if (loop.phase != ACCUMULATING) revert BadPhase();
        if (loopWei != 0) {
            weightOf[cohort][msg.sender] += loopWei;
            loop.eligible += loopWei;
            loop.balance += loopWei;
            loopVault += loopWei;
        }
        if (id % COHORT == 0) {
            loop.phase = PROPOSAL;
            loop.openedAt = uint64(block.timestamp);
            loop.deadline = uint64(block.timestamp + PROPOSE_WINDOW);
            if (cohort == LOOP_COUNT && stranded != 0) {
                loop.balance += stranded;
                stranded = 0;
            }
            emit LoopOpened(cohort, loop.balance, loop.deadline);
        }

        _mint(msg.sender, id);
        emit SealMinted(id, msg.sender, dna, nonce, loopWei, devWei);

        if (devWei != 0) _payOrCredit(treasury, devWei);
        if (excess != 0) {
            (bool ok,) = msg.sender.call{value: excess, gas: PUSH_GAS}("");
            if (ok) {
                emit TollRefunded(msg.sender, excess);
            } else {
                _creditClaimable(msg.sender, excess);
            }
        }
    }

    function _payOrCredit(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount, gas: PUSH_GAS}("");
        if (!ok) _creditClaimable(to, amount);
    }

    function _creditClaimable(address to, uint256 amount) internal {
        claimable[to] += amount;
        totalClaimable += amount;
        emit ClaimCredited(to, amount);
    }

    /// @notice Pull payment for refunds / treasury share / loop payouts that
    ///         could not be pushed. Reverts (restoring the credit) if the
    ///         send fails.
    function withdrawClaim() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToClaim();
        claimable[msg.sender] = 0;
        totalClaimable -= amount;
        uint256 mask = _claimableLoops[msg.sender];
        if (mask != 0) {
            _claimableLoops[msg.sender] = 0;
            for (uint256 n = 1; n <= LOOP_COUNT; n++) {
                if (mask & (uint256(1) << n) != 0) _loops[n].claimablePending = false;
            }
        }
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert PayFailed();
        emit ClaimWithdrawn(msg.sender, amount);
    }

    // ---------------------------------------------------------------- loop

    function loopOf(uint256 loopId)
        external
        view
        returns (
            uint256 balance,
            uint256 eligible,
            uint256 payout,
            uint256 participating,
            uint256 deadline,
            uint256 proposalCount,
            uint256 voterCount,
            uint256 winnerId,
            uint256 round,
            uint256 phase,
            address winner,
            uint256 releasedAt,
            uint256 releaseBlock,
            uint256 snap,
            uint256 claimablePending
        )
    {
        if (loopId == 0 || loopId > LOOP_COUNT) revert BadLoop();
        Loop storage loop = _loops[loopId];
        balance = loop.balance;
        eligible = loop.eligible;
        payout = loop.payout;
        participating = loop.participating;
        deadline = _effectiveDeadline(loop);
        proposalCount = loop.proposalCount;
        voterCount = loop.voterCount;
        winnerId = loop.winnerId;
        round = loop.round;
        phase = _effectivePhase(loop);
        winner = loop.winner;
        releasedAt = loop.releasedAt;
        releaseBlock = loop.releaseBlock;
        snap = loop.snap ? 1 : 0;
        claimablePending = loop.claimablePending ? 1 : 0;
    }

    function proposalOf(uint256 loopId, uint256 proposalId)
        external
        view
        returns (
            address proposer,
            address recipient,
            uint256 votes,
            uint256 category,
            bool accepted,
            string memory title,
            string memory description,
            string memory url
        )
    {
        Proposal storage item = _proposals[loopId][proposalId];
        proposer = item.proposer;
        recipient = item.recipient;
        votes = roundVotes[loopId][_loops[loopId].round][proposalId];
        category = item.category;
        accepted = item.accepted;
        title = item.title;
        description = item.description;
        url = item.url;
    }

    function voterCast(uint256 loopId, address who) external view returns (bool) {
        return _voted[loopId][_loops[loopId].round][who];
    }

    function hasProposed(uint256 loopId, address who) external view returns (bool) {
        return _proposed[loopId][_loops[loopId].round][who];
    }

    function _effectivePhase(Loop storage loop) internal view returns (uint8) {
        if (loop.phase == PROPOSAL && block.timestamp >= uint256(loop.openedAt) + PROPOSE_WINDOW) {
            return VOTING;
        }
        return loop.phase;
    }

    function _effectiveDeadline(Loop storage loop) internal view returns (uint256) {
        uint8 phase = _effectivePhase(loop);
        if (phase == PROPOSAL) return uint256(loop.openedAt) + PROPOSE_WINDOW;
        if (phase == VOTING) return uint256(loop.openedAt) + PROPOSE_WINDOW + VOTE_WINDOW;
        return loop.deadline;
    }

    function propose(
        uint256 loopId,
        address recipient,
        uint8 category,
        string calldata title,
        string calldata description,
        string calldata url
    ) external nonReentrant {
        _requireLoop(loopId);
        if (recipient == address(0) || category > 5) revert BadProposal();
        uint256 titleLen = bytes(title).length;
        uint256 descLen = bytes(description).length;
        if (titleLen == 0 || titleLen > 64 || descLen == 0 || descLen > 280 || bytes(url).length > 120) {
            revert BadProposal();
        }
        Loop storage loop = _loops[loopId];
        if (loop.phase != PROPOSAL || block.timestamp >= uint256(loop.openedAt) + PROPOSE_WINDOW) {
            revert BadPhase();
        }
        if (weightOf[loopId][msg.sender] == 0) revert Ineligible();
        if (_proposed[loopId][loop.round][msg.sender]) revert AlreadyProposed();
        _proposed[loopId][loop.round][msg.sender] = true;
        uint256 proposalId = uint256(loop.proposalCount) + 1;
        loop.proposalCount = uint32(proposalId);
        Proposal storage item = _proposals[loopId][proposalId];
        item.proposer = msg.sender;
        item.recipient = recipient;
        item.createdAt = uint64(block.timestamp);
        item.round = loop.round;
        item.category = category;
        item.title = title;
        item.description = description;
        item.url = url;
        emit ProposalCreated(loopId, proposalId, msg.sender, recipient, category, title, description, url);
    }

    function acceptProposal(uint256 loopId, uint256 proposalId) external nonReentrant {
        _requireLoop(loopId);
        Loop storage loop = _loops[loopId];
        if (loop.phase != PROPOSAL || block.timestamp >= uint256(loop.openedAt) + PROPOSE_WINDOW) {
            revert BadPhase();
        }
        Proposal storage item = _proposals[loopId][proposalId];
        if (item.proposer == address(0) || item.round != loop.round) revert BadProposal();
        if (msg.sender != item.recipient) revert NotRecipient();
        if (item.accepted) revert BadPhase();
        item.accepted = true;
        emit ProposalAccepted(loopId, proposalId, msg.sender);
    }

    function vote(uint256 loopId, uint256 proposalId) external nonReentrant {
        _requireLoop(loopId);
        Loop storage loop = _loops[loopId];
        uint256 voteStart = uint256(loop.openedAt) + PROPOSE_WINDOW;
        uint256 voteEnd = voteStart + VOTE_WINDOW;
        if (
            (loop.phase != PROPOSAL && loop.phase != VOTING) || block.timestamp < voteStart
                || block.timestamp >= voteEnd
        ) revert BadPhase();
        if (loop.phase == PROPOSAL) {
            loop.phase = VOTING;
            loop.deadline = uint64(voteEnd);
            emit VotingOpened(loopId, uint64(voteEnd), loop.round);
        }
        uint256 weight = weightOf[loopId][msg.sender];
        if (weight == 0) revert Ineligible();
        uint16 round = loop.round;
        if (_voted[loopId][round][msg.sender]) revert AlreadyVoted();
        if (proposalId != 0) {
            Proposal storage item = _proposals[loopId][proposalId];
            if (item.proposer == address(0) || item.round != round || !item.accepted) revert NotAccepted();
        }
        _voted[loopId][round][msg.sender] = true;
        roundVotes[loopId][round][proposalId] += weight;
        loop.participating += weight;
        loop.voterCount += 1;
        emit VoteCast(loopId, proposalId, msg.sender, weight, round);
    }

    /// @notice Flip proposals -> voting (anchored deadline), or tally once the
    ///         anchored voting window has ended. Callable by anyone; calling
    ///         late never extends a window.
    function advance(uint256 loopId) external nonReentrant {
        _requireLoop(loopId);
        Loop storage loop = _loops[loopId];
        uint256 voteStart = uint256(loop.openedAt) + PROPOSE_WINDOW;
        uint256 voteEnd = voteStart + VOTE_WINDOW;
        if (loop.phase == PROPOSAL) {
            if (block.timestamp < voteStart) revert TooEarly();
            if (block.timestamp < voteEnd) {
                loop.phase = VOTING;
                loop.deadline = uint64(voteEnd);
                emit VotingOpened(loopId, uint64(voteEnd), loop.round);
                return;
            }
            _tally(loopId);
        } else if (loop.phase == VOTING) {
            if (block.timestamp < voteEnd) revert TooEarly();
            _tally(loopId);
        } else {
            revert BadPhase();
        }
    }

    function releaseLoop(uint256 loopId) external nonReentrant {
        _requireLoop(loopId);
        Loop storage loop = _loops[loopId];
        if (loop.phase != TIMELOCK) revert BadPhase();
        if (block.timestamp < loop.deadline) revert TooEarly();
        address to = loop.winner;
        uint256 amount = loop.payout;
        if (to == address(0)) revert NoWinner();
        if (loop.balance < amount) revert PayFailed();
        loop.phase = RELEASED;
        loop.balance -= amount;
        loopVault -= amount;
        loop.releasedAt = uint64(block.timestamp);
        loop.releaseBlock = uint64(block.number);
        if (amount == 0) {
            emit LoopReleased(loopId, to, 0, msg.sender, block.number);
            return;
        }
        // Assume claimable until the push proves otherwise, so state read
        // during the winner's callback never claims "paid" early.
        loop.claimablePending = true;
        (bool ok,) = to.call{value: amount, gas: PUSH_GAS}("");
        if (ok) {
            loop.claimablePending = false;
            emit LoopReleased(loopId, to, amount, msg.sender, block.number);
        } else {
            // Not paid yet: credit the pull balance. UI must not say "Paid"
            // until the winner withdraws (claimable + LoopClaimable event).
            _claimableLoops[to] |= uint256(1) << loopId;
            _creditClaimable(to, amount);
            emit LoopClaimable(loopId, to, amount);
        }
    }

    function _tally(uint256 loopId) internal {
        Loop storage loop = _loops[loopId];
        if (loopId == LOOP_COUNT) {
            // M-1: Loop 20 must not lock/release while an earlier loop can
            // still fail and roll — that balance would strand with nowhere
            // to go. Earlier loops in proposal/voting block the tally
            // (anyone can advance them; windows are anchored, so this only
            // delays Loop 20). Timelock/released/rolled loops can never
            // roll again. Any already-stranded wei is absorbed into
            // Loop 20's balance so the winner (or retry) receives it.
            for (uint256 n = 1; n < LOOP_COUNT; n++) {
                uint8 phase = _loops[n].phase;
                if (phase == PROPOSAL || phase == VOTING) revert TooEarly();
            }
            if (stranded != 0) {
                loop.balance += stranded;
                stranded = 0;
            }
        }
        uint256 count = loop.proposalCount;
        uint16 round = loop.round;
        uint256 best = 0;
        uint256 bestId = 0;
        bool tie = false;
        // Only this round's proposals. Loop 20 retries keep historical
        // proposals in storage; scanning all of them would make tally gas
        // grow every round until it no longer fits in a block.
        uint256 start = loop.roundProposalStart == 0 ? 1 : loop.roundProposalStart;
        for (uint256 i = start; i <= count; i++) {
            Proposal storage item = _proposals[loopId][i];
            if (item.round != round || !item.accepted) continue;
            uint256 tally = roundVotes[loopId][round][i];
            if (tally > best) {
                best = tally;
                bestId = i;
                tie = false;
            } else if (tally == best && tally != 0) {
                tie = true;
            }
        }
        bool quorum = loop.participating > loop.eligible / 2 && loop.voterCount >= MIN_VOTERS;
        if (quorum && bestId != 0 && !tie) {
            address to = _proposals[loopId][bestId].recipient;
            uint256 amount = loop.balance;
            loop.payout = amount;
            loop.snap = true;
            loop.winner = to;
            loop.winnerId = uint32(bestId);
            loop.phase = TIMELOCK;
            loop.deadline = uint64(block.timestamp + TIMELOCK_WINDOW);
            emit LoopLocked(loopId, bestId, to, amount, loop.deadline, loop.participating, loop.voterCount);
            return;
        }
        _fail(loopId);
    }

    function _fail(uint256 loopId) internal {
        Loop storage loop = _loops[loopId];
        emit RoundClosed(loopId, loop.round, loop.participating, loop.voterCount);
        if (loopId == LOOP_COUNT) {
            loop.round += 1;
            loop.phase = PROPOSAL;
            loop.openedAt = uint64(block.timestamp);
            loop.deadline = uint64(block.timestamp + PROPOSE_WINDOW);
            loop.participating = 0;
            loop.voterCount = 0;
            loop.winner = address(0);
            loop.winnerId = 0;
            loop.payout = 0;
            loop.snap = false;
            loop.claimablePending = false;
            loop.roundProposalStart = loop.proposalCount + 1;
            if (stranded != 0) {
                loop.balance += stranded;
                stranded = 0;
            }
            emit LoopRetry(loopId, loop.round, loop.deadline, loop.balance);
            return;
        }
        uint256 amount = loop.balance;
        loop.phase = ROLLED;
        loop.balance = 0;
        loop.participating = 0;
        loop.voterCount = 0;
        _forward(loopId, amount);
    }

    function _forward(uint256 from, uint256 amount) internal {
        if (amount == 0) {
            emit LoopRolled(from, 0, 0);
            return;
        }
        for (uint256 n = from + 1; n <= LOOP_COUNT; n++) {
            Loop storage dest = _loops[n];
            bool accumulating = dest.phase == ACCUMULATING;
            bool inProposalWindow =
                dest.phase == PROPOSAL && block.timestamp < uint256(dest.openedAt) + PROPOSE_WINDOW;
            if (accumulating || inProposalWindow) {
                dest.balance += amount;
                emit LoopRolled(from, amount, n);
                return;
            }
        }
        stranded += amount;
        emit Stranded(from, amount);
    }

    function _requireLoop(uint256 loopId) internal pure {
        if (loopId == 0 || loopId > LOOP_COUNT) revert BadLoop();
    }

    // ---------------------------------------------------------------- wick

    function _liveMotes(uint256 nowTs) internal view virtual returns (uint256) {
        if (nextId > MAX_SUPPLY) return anchorMotes;
        if (lastMintAt == 0) return anchorMotes;
        uint256 idle = nowTs > lastMintAt ? nowTs - lastMintAt : 0;
        uint256 cooled = idle / COOL_EVERY;
        uint256 raw = anchorMotes > cooled ? anchorMotes - cooled : 0;
        if (raw > CEILING_MOTES) raw = CEILING_MOTES;
        uint256 hearth = _relaxed(generationOf(nextId), idle);
        return raw < hearth ? hearth : raw;
    }

    function _hearth(uint256 generation) internal pure returns (uint256 motes) {
        motes = (14 + generation) * MOTES_PER_BIT;
        if (motes > CEILING_MOTES) motes = CEILING_MOTES;
        if (motes < BEDROCK_MOTES) motes = BEDROCK_MOTES;
    }

    function _relaxed(uint256 generation, uint256 idle) internal pure returns (uint256) {
        uint256 base = _hearth(generation);
        if (idle <= STILL_AFTER) return base;
        uint256 sink = (idle - STILL_AFTER) / COOL_EVERY;
        if (sink > MAX_HEARTH_SINK) sink = MAX_HEARTH_SINK;
        if (base <= sink) return BEDROCK_MOTES;
        uint256 motes = base - sink;
        return motes < BEDROCK_MOTES ? BEDROCK_MOTES : motes;
    }

    // --------------------------------------------------------------- proof

    function _challengeFor(uint256 tokenId, bytes32 parentDna, uint64 parentNonce, uint16 parentGeneration)
        internal
        view
        returns (bytes32)
    {
        if (tokenId == 1) {
            // Domain-separated genesis: chain + this deployment, so proofs
            // from testnet rehearsals or other deployments never replay.
            return keccak256(
                abi.encodePacked(
                    bytes1(0x01), block.chainid, address(this), keccak256("OUROBOROS/v1/genesis"), uint256(1)
                )
            );
        }
        return keccak256(
            abi.encodePacked(bytes1(0x01), parentDna, parentNonce, uint16(tokenId - 1), parentGeneration)
        );
    }

    function _derive(bytes32 current, uint256 tokenId, uint16 generation, uint64 nonce)
        internal
        pure
        returns (bytes32 dna, bytes32 echo)
    {
        bytes32 embryo = keccak256(abi.encodePacked(bytes1(0x02), current, tokenId, generation, nonce));
        dna = keccak256(abi.encodePacked(bytes1(0x03), embryo, current, tokenId));
        echo = keccak256(abi.encodePacked(bytes1(0x04), dna, embryo, current));
    }

    function _clears(bytes32 echo, uint8 bits) internal pure returns (bool) {
        if (bits == 0 || bits > 64) revert BadDifficulty(bits);
        return uint256(echo) < (uint256(1) << (256 - bits));
    }

    function _leadingZeros(uint256 x) internal pure returns (uint16 n) {
        if (x == 0) return 256;
        if (x < (uint256(1) << 128)) {
            n += 128;
            x <<= 128;
        }
        if (x < (uint256(1) << 192)) {
            n += 64;
            x <<= 64;
        }
        if (x < (uint256(1) << 224)) {
            n += 32;
            x <<= 32;
        }
        if (x < (uint256(1) << 240)) {
            n += 16;
            x <<= 16;
        }
        if (x < (uint256(1) << 248)) {
            n += 8;
            x <<= 8;
        }
        if (x < (uint256(1) << 252)) {
            n += 4;
            x <<= 4;
        }
        if (x < (uint256(1) << 254)) {
            n += 2;
            x <<= 2;
        }
        if (x < (uint256(1) << 255)) n += 1;
    }

    // ------------------------------------------------------------ metadata

    /// @notice True once all 10,000 seals have minted and the collection
    ///         artwork reveals.
    function revealed() public view returns (bool) {
        return mintedCount == MAX_SUPPLY;
    }

    /// @notice Covered collection mark until the collection mints out,
    ///         then the artwork for every seal at once.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        bool isRevealed = revealed();
        string memory image;
        string memory attributes;
        string memory chapter = Strings.toString(generationOf(tokenId));
        string memory difficulty = string.concat(Strings.toString(difficultyOf[tokenId]), " bits");
        if (!isRevealed) {
            image = _covered();
            attributes = string.concat(
                _attr("Chapter", chapter),
                ",",
                _attr("Difficulty", difficulty),
                ",",
                _attr("Revealed", "No")
            );
        } else {
            bytes32 dna = dnaOf[tokenId];
            uint256 bg = _nibble(dna, 0);
            (string memory bgHex, string memory ink, string memory accent) = _palette(bg);
            uint256 slot = (uint256(dna) >> 44) & 0xf;
            image = _seal(bgHex, ink, accent, _headX(slot), _headY(slot), 8 + (_nibble(dna, 1) % 9));
            attributes = string.concat(
                _attr("Chapter", chapter),
                ",",
                _attr("Difficulty", difficulty),
                ",",
                _attr("Background", _paletteName(bg)),
                ",",
                _attr("Mutation", _mutationName(dna)),
                ",",
                _attr("Revealed", "Yes"),
                ",",
                _attr("Discoverer", Strings.toHexString(discovererOf[tokenId]))
            );
        }
        string memory json = string.concat(
            '{"name":"Ouroboros #',
            Strings.toString(tokenId),
            '","description":"Self-proving seal, covered until all 10,000 seals have minted. Holding a seal pays nothing; no token.",',
            '"attributes":[',
            attributes,
            '],"image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(image)),
            '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    /// @notice ERC-2981 royalties: 5% of every secondary sale to the
    ///         treasury. Immutable; marketplaces may or may not honour it.
    function royaltyInfo(uint256, uint256 salePrice) external view returns (address, uint256) {
        return (treasury, salePrice / 20); // 5%; division first, never overflows
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == 0x2a55205a || super.supportsInterface(interfaceId); // ERC-2981
    }

    /// @notice Collection-level metadata for marketplaces (OpenSea etc.).
    function contractURI() external view returns (string memory) {
        string memory image = _covered();
        string memory json = string.concat(
            '{"name":"Ouroboros",',
            '"description":"10,000 self-proving seals: find the seal, then mint it. Artwork covered until all 10,000 have minted, then all reveal. Holding pays nothing; no token.",',
            '"image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(image)),
            '","external_link":"https://ouroborosnft.xyz",',
            '"seller_fee_basis_points":500,"fee_recipient":"',
            Strings.toHexString(treasury),
            '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function _nibble(bytes32 dna, uint256 index) internal pure returns (uint256) {
        return (uint256(dna) >> (index * 4)) & 0xf;
    }

    function _attr(string memory traitType, string memory value) internal pure returns (string memory) {
        return string.concat('{"trait_type":"', traitType, '","value":"', value, '"}');
    }

    function _mutationName(bytes32 dna) internal pure returns (string memory) {
        uint256 byte32 = (uint256(dna) >> 32) & 0xff;
        if (byte32 == 0) return "Fixed point";
        if ((byte32 & 0x0f) == 0) return "Echo";
        return "Field";
    }

    function _paletteName(uint256 index) internal pure returns (string memory) {
        if (index == 0) return "Obsidian";
        if (index == 1) return "Lampblack";
        if (index == 2) return "Bone";
        if (index == 3) return "Verdigris";
        if (index == 4) return "Oxide";
        if (index == 5) return "Brine";
        if (index == 6) return "Soot";
        if (index == 7) return "Parchment";
        if (index == 8) return "Ember";
        if (index == 9) return "Nightglass";
        if (index == 10) return "Copper";
        if (index == 11) return "Ash";
        if (index == 12) return "Ink";
        if (index == 13) return "Patina";
        if (index == 14) return "Goldleaf";
        return "Voidwell";
    }

    function _palette(uint256 index) internal pure returns (string memory bg, string memory ink, string memory accent) {
        if (index == 2) return ("#efe6d6", "#1c1915", "#1f6f5b");
        if (index == 7) return ("#e6d7bc", "#2a2118", "#7a3e2e");
        if (index == 10) return ("#2a1c14", "#f6eadc", "#e0a15a");
        if (index == 3) return ("#102824", "#e7f4ef", "#e4bc78");
        return ("#141210", "#f3efe6", "#1f8a70");
    }

    function _headX(uint256 slot) internal pure returns (uint256) {
        if (slot == 1) return 297;
        if (slot == 2) return 346;
        if (slot == 3) return 379;
        if (slot == 4) return 390;
        if (slot == 5) return 379;
        if (slot == 6) return 346;
        if (slot == 7) return 297;
        if (slot == 8) return 240;
        if (slot == 9) return 183;
        if (slot == 10) return 134;
        if (slot == 11) return 101;
        if (slot == 12) return 90;
        if (slot == 13) return 101;
        if (slot == 14) return 134;
        if (slot == 15) return 183;
        return 240;
    }

    function _headY(uint256 slot) internal pure returns (uint256) {
        if (slot == 1) return 101;
        if (slot == 2) return 134;
        if (slot == 3) return 183;
        if (slot == 4) return 240;
        if (slot == 5) return 297;
        if (slot == 6) return 346;
        if (slot == 7) return 379;
        if (slot == 8) return 390;
        if (slot == 9) return 379;
        if (slot == 10) return 346;
        if (slot == 11) return 297;
        if (slot == 12) return 240;
        if (slot == 13) return 183;
        if (slot == 14) return 134;
        if (slot == 15) return 101;
        return 90;
    }

    /// @notice Covered emblem, matching public/cover.svg on the site:
    ///         flat warm black, double hairline frame, bold gold ring with
    ///         a gap at the top, bone diamond head with a mint eye, and a
    ///         hairline tick circle around an empty centre. No text.
    function _covered() internal pure returns (string memory) {
        return
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480">'
            '<rect width="480" height="480" fill="#12100c"/>'
            '<rect x="16" y="16" width="448" height="448" fill="none" stroke="#3d372c"/>'
            '<rect x="22" y="22" width="436" height="436" fill="none" stroke="#3d372c" stroke-opacity=".6"/>'
            '<circle cx="240" cy="240" r="155" fill="none" stroke="#c9a45c" stroke-opacity=".45" stroke-width="7" stroke-dasharray="2 14.2"/>'
            '<circle cx="240" cy="240" r="145" fill="none" stroke="#ece5d8" stroke-opacity=".16"/>'
            '<circle cx="240" cy="240" r="91" fill="none" stroke="#ece5d8" stroke-opacity=".25"/>'
            '<path d="M195 130A119 119 0 1 0 285 130" fill="none" stroke="#c9a45c" stroke-width="16"/>'
            '<polygon points="285,111 298,130 285,149 272,130" fill="#ece5d8"/>'
            '<circle cx="285" cy="130" r="2.6" fill="#7fd1ae"/></svg>';
    }

    function _seal(string memory bg, string memory ink, string memory accent, uint256 hx, uint256 hy, uint256 stroke)
        internal
        pure
        returns (string memory)
    {
        return string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480">',
            '<rect width="480" height="480" fill="',
            bg,
            '"/><circle cx="240" cy="240" r="150" fill="none" stroke="',
            ink,
            '" stroke-width="',
            Strings.toString(stroke),
            '"/><circle cx="',
            Strings.toString(hx),
            '" cy="',
            Strings.toString(hy),
            '" r="18" fill="',
            accent,
            '"/></svg>'
        );
    }
}

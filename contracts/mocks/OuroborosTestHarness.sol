// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ouroboros} from "../Ouroboros.sol";

/// @notice Test-only subclass. Overrides the wick to 1 bit so loop tests can
///         mint hundreds of seals, and seeds loop state directly so Loop 20
///         retry / stranded / roll-into-voting paths are reachable without
///         minting 10,000 seals. Never deploy this.
contract OuroborosTestHarness is Ouroboros {
    bool public lowDifficulty = true;

    constructor(address treasury_, address priceFeed_) Ouroboros(treasury_, priceFeed_) {}

    function setLowDifficulty(bool low) external {
        lowDifficulty = low;
    }

    function _liveMotes(uint256 nowTs) internal view override returns (uint256) {
        if (lowDifficulty) return MOTES_PER_BIT; // 8 motes = 1 bit
        return super._liveMotes(nowTs);
    }

    /// @notice Fund the harness so seeded loop balances are backed by ETH.
    function deposit() external payable {}

    function setMinted(uint256 minted) external {
        mintedCount = minted;
        nextId = minted + 1;
    }

    function setAnchor(uint256 motes, uint256 lastMint) external {
        anchorMotes = motes;
        lastMintAt = lastMint;
    }

    function setWeight(uint256 loopId, address who, uint256 amount) external {
        weightOf[loopId][who] = amount;
    }

    function setStranded(uint256 amount) external {
        stranded = amount;
        loopVault += amount;
    }

    /// @param phase 0 accumulating, 1 proposal, 2 voting, 3 timelock,
    ///              4 released, 5 rolled
    function seedLoop(
        uint256 loopId,
        uint256 balance,
        uint256 eligible,
        uint64 openedAt,
        uint8 phase
    ) external {
        Loop storage loop = _loops[loopId];
        loop.balance = balance;
        loop.eligible = eligible;
        loop.openedAt = openedAt;
        loop.phase = phase;
        loop.deadline = openedAt + uint64(PROPOSE_WINDOW);
        loopVault += balance;
    }
}

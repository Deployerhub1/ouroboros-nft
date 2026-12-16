import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ConfirmDialog, buttonClass } from "@/components/ui";
import { NetworkPill, sendChainTransaction, useWallet } from "@/components/wallet";
import { cn } from "@/lib/cn";
import {
  byteLength,
  formatDateTime,
  formatEthExact,
  formatEthWei,
  padId,
  shortHex,
} from "@/lib/ouroboros/format";
import { waitForReceipt, withdrawClaimCalldata } from "@/lib/ouroboros/chain";
import {
  CHAIN_CATEGORIES,
  DISCLAIMER,
  PHASES,
  PROPOSALS_PER_PAGE,
  discoveredInLoop,
  encodeAccept,
  encodeAdvance,
  encodePropose,
  encodeRelease,
  encodeVote,
  focusLoopId,
  formatRemaining,
  isPaid,
  loadBoard,
  loadProposals,
  loadVoter,
  quorumMet,
  readClaimable,
  weightShare,
  type LoopBoard,
  type LoopView,
  type ProposalPage,
} from "@/lib/ouroboros/loop-chain";
import { LOOP_COUNT, loopBounds } from "@/lib/ouroboros/loop";
import { isAddress, type Hex } from "@/lib/ouroboros/protocol";
import {
  CONTRACT_ADDRESS,
  FAUCET_URL,
  ROBINHOOD,
  SETTLEMENT_CHAIN_ID,
  explorerTxUrl,
} from "@/lib/ouroboros/wick";

export function LoopIntro({ children }: { children?: ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-xs uppercase tracking-widest text-muted">Community funding</p>
        <NetworkPill />
      </div>
      <h1 className="mt-3 font-display text-4xl text-bone sm:text-5xl">The Loop</h1>
      <p className="mt-3 max-w-2xl text-muted">
        40% of every mint price stays in the contract, grouped by 500 seals. Original minters who
        paid vote on one recipient for the whole balance. It is never paid to holders, voters, or
        the team. Holding a seal pays you nothing.
      </p>
      {children}
      <details className="mt-10 border border-line bg-surface p-5">
        <summary className="min-h-11 font-display text-xl text-bone">
          How The Loop works ▾
        </summary>
        <ol className="mt-4 space-y-3 text-sm text-muted">
          <li>
            <strong className="text-bone">1 · Collecting.</strong> 40% of every mint price in this
            group of 500 stays in the contract. The other 60% goes to the collection wallet.
            Nothing is added on top.
          </li>
          <li>
            <strong className="text-bone">2 · Proposals (3 days).</strong> When the 500th seal
            mints, original minters who paid can each propose one recipient for the whole balance.
            The recipient must accept. Proposals can't be edited, and if your recipient never
            accepts you can't submit another.
          </li>
          <li>
            <strong className="text-bone">3 · Voting (5 days).</strong> Put your whole voting
            share behind one proposal, or abstain. You can't split it. Selling your seal does not
            move your share; free mints have no share.
          </li>
          <li>
            <strong className="text-bone">4 · Payment (after a 2-day wait).</strong> The proposal
            with the most share wins, but only if over half of all share took part, from at least
            3 minters. A tie or low turnout rolls the money into a later loop. Once the wait ends,
            the keeper releases the payment to the winner automatically — anyone can also trigger
            it, and the caller receives nothing. “Paid” is shown only after the money actually
            moves.
          </li>
        </ol>
        <p className="mt-4 border border-line bg-ink p-4 text-sm text-bone">{DISCLAIMER}</p>
        <p className="mt-3 text-sm text-muted">
          The contract decides the winner, balance, quorum, and payment. This page only shows what
          the contract reports.
        </p>
      </details>
    </>
  );
}

function unavailableCopy(kind: Exclude<LoopBoard["kind"], "live">): string {
  if (kind === "missing") {
    return CONTRACT_ADDRESS
      ? "The pinned contract could not be found on this network yet. Loop balances and votes will appear here once it is live — nothing here is a balance or a vote until the contract says so."
      : "Contract not pinned yet. Loop balances and votes will appear here once the official contract address is published. Nothing here is a balance or a vote until the contract says so.";
  }
  return "Loop data could not be read from the chain just now. Nothing has changed on-chain — try again in a moment.";
}

export function LoopHome() {
  const [refreshKey, setRefreshKey] = useState(0);
  const board = useLoopBoard(refreshKey);
  if (board === "loading") return <p className="mt-8 text-muted">Reading The Loop from the chain…</p>;
  if (board.kind !== "live") return <Unavailable kind={board.kind} />;
  const id = focusLoopId(board.loops, board.minted);
  const loop = board.loops[id - 1];
  if (!loop) return <p className="mt-8 text-gold">Loop data unavailable.</p>;
  return (
    <>
      {board.stranded > 0n ? (
        <p className="mt-6 border border-gold bg-surface p-4 text-sm text-bone">
          {formatEthWei(board.stranded.toString())} ETH is set aside in the contract because no
          open loop could take a roll. It joins Loop 20 when that loop opens, and is never sent to
          the collection wallet.
        </p>
      ) : null}
      <LoopBody
        loop={loop}
        minted={board.minted}
        onRefresh={() => setRefreshKey((k) => k + 1)}
      />
      <h2 className="mt-10 font-display text-2xl text-bone">All 20 loops</h2>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {board.loops.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 py-3">
            <div>
              <p className="font-mono text-sm text-bone">
                Loop {item.id} · seals {loopBounds(item.id).start.toLocaleString("en-US")}–
                {loopBounds(item.id).end.toLocaleString("en-US")}
              </p>
              <p className="font-mono text-xs text-muted">
                {PHASES[item.phase] ?? "Unknown"} · {formatEthWei(item.balance.toString())} ETH
                {isPaid(item) ? " · Paid" : item.claimablePending ? " · Waiting to be withdrawn" : ""}
              </p>
            </div>
            <Link
              to="/loop/$id"
              params={{ id: String(item.id) }}
              aria-label={`Open Loop ${item.id}`}
              className={buttonClass("ghost")}
            >
              Open
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function LoopDetail({ id }: { id: number }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const board = useLoopBoard(refreshKey);
  if (board === "loading") return <p className="mt-8 text-muted">Reading this loop from the chain…</p>;
  if (board.kind !== "live") return <Unavailable kind={board.kind} />;
  const loop = board.loops[id - 1];
  if (!loop) return <p className="mt-8 text-gold">Loop data unavailable.</p>;
  return (
    <LoopBody loop={loop} minted={board.minted} onRefresh={() => setRefreshKey((k) => k + 1)} />
  );
}

function Unavailable({ kind }: { kind: Exclude<LoopBoard["kind"], "live"> }) {
  return (
    <div className="mt-8 border border-line bg-surface p-5">
      <p className="text-gold">{unavailableCopy(kind)}</p>
      <Link to="/" className={cn(buttonClass("primary"), "mt-4")}>
        Go to mint
      </Link>
    </div>
  );
}

function useLoopBoard(refreshKey: number) {
  const [board, setBoard] = useState<LoopBoard | "loading">("loading");
  useEffect(() => {
    let live = true;
    const pull = () => {
      if (document.hidden) return;
      void loadBoard(CONTRACT_ADDRESS).then((next) => {
        if (live) setBoard(next);
      });
    };
    pull();
    const timer = window.setInterval(pull, 15_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [refreshKey]);
  return board;
}

type ConfirmState =
  | { kind: "vote"; proposalId: number; title: string }
  | { kind: "abstain" }
  | { kind: "propose"; data: Hex; recipient: string; title: string }
  | null;

function LoopBody({
  loop,
  minted,
  onRefresh,
}: {
  loop: LoopView;
  minted: number;
  onRefresh: () => void;
}) {
  const address = useWallet((state) => state.address);
  const chainId = useWallet((state) => state.chainId);
  const balanceWei = useWallet((state) => state.balanceWei);
  const [page, setPage] = useState(0);
  const [proposals, setProposals] = useState<ProposalPage | null | "loading">("loading");
  const [voter, setVoter] = useState<
    { weight: bigint; voted: boolean; proposed: boolean } | null | "loading"
  >("loading");
  const [claimable, setClaimable] = useState<bigint>(0n);
  const [note, setNote] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const bounds = loopBounds(loop.id);
  const ready = address !== null && chainId === SETTLEMENT_CHAIN_ID;
  const paid = isPaid(loop);

  useEffect(() => {
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const reloadProposals = useCallback(async () => {
    if (!CONTRACT_ADDRESS) return;
    const next = await loadProposals(
      CONTRACT_ADDRESS,
      loop.id,
      loop.proposalCount,
      page * PROPOSALS_PER_PAGE,
    );
    setProposals(next);
  }, [loop.id, loop.proposalCount, page]);

  useEffect(() => {
    setProposals("loading");
    void reloadProposals();
  }, [reloadProposals, loop.phase, loop.voterCount]);

  const reloadVoter = useCallback(async () => {
    if (!address || !CONTRACT_ADDRESS) {
      setVoter(null);
      setClaimable(0n);
      return;
    }
    const [nextVoter, nextClaimable] = await Promise.all([
      loadVoter(CONTRACT_ADDRESS, loop.id, address),
      readClaimable(address, CONTRACT_ADDRESS).catch(() => 0n),
    ]);
    setVoter(nextVoter);
    setClaimable(nextClaimable);
  }, [address, loop.id]);

  useEffect(() => {
    setVoter("loading");
    void reloadVoter();
  }, [reloadVoter, loop.phase, loop.voterCount, loop.proposalCount]);

  async function send(data: Hex, successNote: string) {
    if (!CONTRACT_ADDRESS) {
      setNote("Contract not pinned yet.");
      return;
    }
    if (!address || chainId !== SETTLEMENT_CHAIN_ID) {
      setNote(`Connect a wallet on ${ROBINHOOD.chainName} first. Nothing was sent.`);
      return;
    }
    if (balanceWei === 0n) {
      setNote("This wallet has no ETH for gas. Even actions that send no payment need gas.");
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const hash = await sendChainTransaction({
        from: address,
        to: CONTRACT_ADDRESS,
        data,
        valueWei: "0",
      });
      setTx(hash);
      setNote("Transaction sent. Waiting for confirmation…");
      const receipt = await waitForReceipt(hash, { confirmations: 2, timeoutMs: 120_000 });
      if (!receipt) {
        setNote("Still confirming. This page refreshes from the chain — check the explorer link.");
      } else if (receipt.status !== "0x1") {
        setNote("That transaction did not go through. Nothing changed on-chain except gas.");
      } else {
        setNote(successNote);
      }
      onRefresh();
      await Promise.all([reloadProposals(), reloadVoter()]);
      void useWallet.getState().refresh();
    } catch (error) {
      setNote(error instanceof Error ? error.message : "The wallet did not send the transaction.");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const phaseLabel = PHASES[loop.phase] ?? "Unknown";
  const deadlineMs = Number(loop.deadline) * 1000;
  const inWindow = loop.deadline === 0n || nowSec < Number(loop.deadline);
  const voterWeight = voter && voter !== "loading" ? voter.weight : 0n;
  const canAct =
    ready && voter !== "loading" && voter !== null && voterWeight > 0n;
  const youCan =
    loop.phase === 0
      ? "This loop is still collecting. Proposals open when seal " +
        bounds.end.toLocaleString("en-US") +
        " mints."
      : loop.phase === 1
        ? canAct && voter && !voter.proposed
          ? "You can submit one proposal."
          : "Proposals are open for original minters who paid in this loop."
        : loop.phase === 2
          ? canAct && voter && !voter.voted
            ? "You can vote or abstain with your full share."
            : "Voting is open for original minters who paid in this loop."
          : loop.phase === 3
            ? "A winner is locked. The keeper releases the payment automatically after the 2-day wait — anyone can also trigger it."
            : paid
              ? "This loop has paid its recipient."
              : loop.claimablePending
                ? "The winner's money is waiting in the contract for them to withdraw."
                : "This loop rolled its funds into a later loop.";

  return (
    <section aria-label={`Loop ${loop.id}`} className="mt-6 border border-line bg-surface p-5 sm:p-6">
      <p className="font-mono text-xs uppercase tracking-widest text-gold">
        Loop {loop.id} · Seals {bounds.start.toLocaleString("en-US")}–
        {bounds.end.toLocaleString("en-US")}
        {loop.round > 0 ? ` · Round ${loop.round + 1}` : ""}
      </p>
      <h2 className="mt-2 font-display text-3xl text-bone">
        {phaseLabel}
        {paid ? " · Paid" : ""}
      </h2>
      <p className="mt-2 text-muted">
        {discoveredInLoop(loop.id, minted).toLocaleString("en-US")} / 500 minted
        {(loop.phase === 1 || loop.phase === 2 || loop.phase === 3) && loop.deadline > 0n
          ? ` · ${formatRemaining(loop.deadline, nowSec)} (until ${formatDateTime(deadlineMs)})`
          : ""}
      </p>
      <p className="mt-3 border-l-2 border-gold pl-3 text-bone">{youCan}</p>

      <dl className="mt-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Fact label="Loop balance" value={`${formatEthWei(loop.balance.toString())} ETH`} />
        <Fact
          label="Your voting share"
          value={
            !address
              ? "Connect wallet"
              : voter === "loading"
                ? "Reading…"
                : `${formatEthWei(voterWeight.toString())} ETH`
          }
        />
        <Fact
          label="Share taking part"
          value={`${formatEthWei(loop.participating.toString())} / ${formatEthWei(loop.eligible.toString())} ETH`}
        />
        <Fact label="Minters voting" value={`${loop.voterCount} (need 3+)`} />
        {loop.snap ? (
          <Fact label="Locked amount" value={`${formatEthWei(loop.payout.toString())} ETH`} />
        ) : null}
        {loop.phase >= 3 && loop.winner !== "0x0000000000000000000000000000000000000000" ? (
          <Fact label={paid ? "Paid to" : "Recipient"} value={shortHex(loop.winner, 6, 4)} />
        ) : null}
      </dl>
      <p className="mt-3 text-sm text-muted">
        {loop.eligible === 0n
          ? "No original minter paid a mint price in this loop yet, so there is no voting share."
          : `More than half of all share must take part, from at least 3 minters. ${
              quorumMet(loop) ? "That bar is met." : "That bar is not met yet."
            } Abstaining counts toward taking part, but not for any proposal.`}
      </p>

      {paid ? (
        <p className="mt-3 text-mist">
          Paid. Loop {loop.id} sent {formatEthWei(loop.payout.toString())} ETH to{" "}
          {shortHex(loop.winner, 6, 4)}.
        </p>
      ) : null}
      {loop.claimablePending ? (
        <p className="mt-3 text-gold">
          Released, but not paid yet: the recipient's wallet could not receive ETH directly, so{" "}
          {formatEthWei(loop.payout.toString())} ETH waits in the contract for them to withdraw.
        </p>
      ) : null}
      {loop.phase === 5 ? (
        <p className="mt-3 text-muted">
          This loop did not reach a winner, so its funds rolled into a later loop. They were not
          paid to the team, voters, or holders.
        </p>
      ) : null}

      {claimable > 0n ? (
        <div className="mt-5 border border-gold bg-ink p-4">
          <p className="text-sm text-bone">
            You have {formatEthExact(claimable)} ETH waiting to withdraw.
          </p>
          <button
            type="button"
            className={cn(buttonClass("gold"), "mt-3 w-full sm:w-auto")}
            disabled={busy || !ready}
            onClick={() => void send(withdrawClaimCalldata(), "Withdrawn. The ETH is in your wallet.")}
          >
            Withdraw {formatEthExact(claimable)} ETH
          </button>
        </div>
      ) : null}

      {tx ? (
        <p className="mt-4 text-sm">
          <a className="text-mist underline" href={explorerTxUrl(tx)} target="_blank" rel="noreferrer">
            Transaction on the explorer ↗
          </a>
          {!paid ? (
            <span className="text-muted"> · Nothing is called “paid” until the chain confirms it.</span>
          ) : null}
        </p>
      ) : null}
      {address && balanceWei === 0n ? (
        <p className="mt-3 text-sm text-gold">
          This wallet has no ETH for gas.{" "}
          {FAUCET_URL ? (
            <a className="underline" href={FAUCET_URL} target="_blank" rel="noreferrer">
              Get testnet ETH
            </a>
          ) : (
            "Fund it on Robinhood Chain first."
          )}
        </p>
      ) : null}
      {!ready && (loop.phase === 1 || loop.phase === 2 || loop.phase === 3 || claimable > 0n) ? (
        <div className="mt-4 flex flex-wrap gap-3">
          {!address ? (
            <button
              type="button"
              className={buttonClass("primary")}
              onClick={() => void useWallet.getState().connect()}
            >
              Connect wallet
            </button>
          ) : (
            <button
              type="button"
              className={buttonClass("danger")}
              onClick={() => void useWallet.getState().switchChain()}
            >
              Switch to {ROBINHOOD.chainName}
            </button>
          )}
        </div>
      ) : null}

      <h3 className="mt-8 font-display text-2xl text-bone">
        Proposals
        {proposals && proposals !== "loading" ? (
          <span className="ml-2 font-mono text-sm text-muted">
            {proposals.total} total
            {proposals.total > PROPOSALS_PER_PAGE
              ? ` · showing ${proposals.offset + 1}–${proposals.offset + proposals.proposals.length}`
              : ""}
          </span>
        ) : null}
      </h3>
      {loop.phase === 0 ? (
        <div className="mt-4 border border-line bg-ink p-4">
          <p className="text-sm text-bone">
            Proposals open when seal {bounds.end.toLocaleString("en-US")} mints — the last seal in
            this loop. Until then this loop is only collecting.
          </p>
          <ProposalGuide />
          <button type="button" className={cn(buttonClass("ghost"), "mt-4")} disabled>
            Proposals not open yet
          </button>
        </div>
      ) : null}
      {loop.phase === 1 && !(canAct && voter && !voter.proposed) ? (
        <div className="mt-4 border border-line bg-ink p-4">
          <p className="text-sm text-bone">
            {!address
              ? "Proposals are open. Connect the wallet you originally minted with in this loop to submit one."
              : voter === "loading"
                ? "Proposals are open. Reading this wallet's voting share…"
                : voterWeight === 0n
                  ? "Proposals are open, but this wallet has no voting share in this loop, so it cannot propose. Only original minters who paid a mint price here can."
                  : "Proposals are open for original minters who paid in this loop."}
          </p>
          <ProposalGuide />
        </div>
      ) : null}
      {proposals === "loading" ? <p className="mt-3 text-muted">Reading proposals…</p> : null}
      {proposals === null ? (
        <p className="mt-3 text-gold">Proposals could not be read just now. Try again shortly.</p>
      ) : null}
      {proposals && proposals !== "loading" ? (
        <>
          <ul className="mt-4 space-y-3">
            {proposals.proposals.length === 0 ? (
              <li className="text-muted">No proposals yet.</li>
            ) : null}
            {proposals.proposals.map((item) => (
              <li key={item.id} className="border border-line p-4">
                <p className="font-mono text-xs uppercase tracking-widest text-muted">
                  #{item.id} · {CHAIN_CATEGORIES[item.category] ?? "Proposal"} ·{" "}
                  {item.accepted ? "Recipient accepted" : "Waiting for the recipient to accept"}
                </p>
                <p className="mt-2 font-display text-xl text-bone">{item.title}</p>
                <p className="mt-2 text-sm text-bone">{item.description}</p>
                <p className="mt-2 font-mono text-xs text-muted">
                  Recipient {shortHex(item.recipient, 6, 4)} · proposed by{" "}
                  {shortHex(item.proposer, 6, 4)} · {formatEthWei(item.votes.toString())} ETH ·{" "}
                  {weightShare(item.votes, loop.participating)} of share taking part
                  {item.url ? ` · ${item.url}` : ""}
                </p>
                <div className="mt-3 flex flex-wrap gap-3">
                  {canAct && item.accepted && loop.phase === 2 && inWindow && voter && !voter.voted ? (
                    <button
                      type="button"
                      className={buttonClass("gold")}
                      disabled={busy}
                      onClick={() =>
                        setConfirm({ kind: "vote", proposalId: item.id, title: item.title })
                      }
                    >
                      Vote with my full share
                    </button>
                  ) : null}
                  {ready &&
                  !item.accepted &&
                  loop.phase === 1 &&
                  inWindow &&
                  address?.toLowerCase() === item.recipient.toLowerCase() ? (
                    <button
                      type="button"
                      className={buttonClass("primary")}
                      disabled={busy}
                      onClick={() =>
                        void send(
                          encodeAccept(loop.id, item.id),
                          "Accepted. This proposal can now receive votes.",
                        )
                      }
                    >
                      Accept as recipient
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {proposals.total > PROPOSALS_PER_PAGE ? (
            <div className="mt-4 flex items-center gap-3">
              <button
                type="button"
                className={buttonClass("ghost")}
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                Previous {PROPOSALS_PER_PAGE}
              </button>
              <span className="font-mono text-xs text-muted">
                Page {page + 1} of {Math.ceil(proposals.total / PROPOSALS_PER_PAGE)}
              </span>
              <button
                type="button"
                className={buttonClass("ghost")}
                disabled={(page + 1) * PROPOSALS_PER_PAGE >= proposals.total}
                onClick={() => setPage((p) => p + 1)}
              >
                Next {PROPOSALS_PER_PAGE}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {canAct && loop.phase === 2 && inWindow && voter && !voter.voted ? (
        <button
          type="button"
          className={cn(buttonClass("ghost"), "mt-4")}
          disabled={busy}
          onClick={() => setConfirm({ kind: "abstain" })}
        >
          Abstain
        </button>
      ) : null}
      {address && voter !== "loading" && voterWeight === 0n && (loop.phase === 1 || loop.phase === 2) ? (
        <p className="mt-4 text-muted">
          This wallet has no voting share in this loop. A free mint, or buying a seal second-hand,
          does not create one.
        </p>
      ) : null}
      {voter && voter !== "loading" && voter.voted ? (
        <p className="mt-4 text-muted">Your share is already in this vote. It cannot be changed.</p>
      ) : null}

      {canAct && loop.phase === 1 && inWindow && voter && !voter.proposed ? (
        <ProposeForm
          busy={busy}
          onPropose={(data, recipient, title) =>
            setConfirm({ kind: "propose", data, recipient, title })
          }
          loopId={loop.id}
        />
      ) : null}
      {voter && voter !== "loading" && voter.proposed && loop.phase === 1 ? (
        <p className="mt-4 text-muted">You already submitted the one proposal this loop allows.</p>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-3">
        {loop.phase === 1 && !inWindow ? (
          <button
            type="button"
            className={buttonClass("primary")}
            disabled={busy}
            onClick={() => void send(encodeAdvance(loop.id), "Voting is open.")}
          >
            Open voting
          </button>
        ) : null}
        {loop.phase === 2 && !inWindow ? (
          <button
            type="button"
            className={buttonClass("primary")}
            disabled={busy}
            onClick={() => void send(encodeAdvance(loop.id), "Votes counted by the contract.")}
          >
            Count the votes
          </button>
        ) : null}
        {loop.phase === 3 && !inWindow && !paid ? (
          <button
            type="button"
            className={buttonClass("gold")}
            disabled={busy}
            onClick={() =>
              void send(
                encodeRelease(loop.id),
                "Release confirmed. If the recipient could not receive ETH directly, it waits for them to withdraw.",
              )
            }
          >
            Release the payment
          </button>
        ) : null}
      </div>
      {loop.phase === 3 && !inWindow ? (
        <p className="mt-2 text-sm text-muted">
          The keeper sends this automatically after the wait; anyone can also trigger it. The
          caller does not receive the funds.
        </p>
      ) : null}

      <div aria-live="polite" role="status">
        {note ? <p className="mt-4 text-sm text-gold">{note}</p> : null}
      </div>
      <p className="mt-6 font-mono text-xs text-muted">
        Loop {loop.id} of {LOOP_COUNT} · Round {loop.round + 1} · Seal #{padId(bounds.start)}–#
        {padId(bounds.end)}
      </p>

      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === "vote"
            ? "Vote with your full share?"
            : confirm?.kind === "abstain"
              ? "Abstain?"
              : "Submit this proposal?"
        }
        confirmLabel={
          confirm?.kind === "vote"
            ? "Yes, vote"
            : confirm?.kind === "abstain"
              ? "Yes, abstain"
              : "Yes, submit proposal"
        }
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.kind === "vote") {
            void send(
              encodeVote(loop.id, confirm.proposalId),
              "Vote confirmed. Your full share is behind that proposal.",
            );
          } else if (confirm.kind === "abstain") {
            void send(encodeVote(loop.id, 0), "Abstention confirmed. You count as taking part.");
          } else {
            void send(
              confirm.data,
              "Proposal submitted. The recipient must accept it before voting opens.",
            );
          }
        }}
      >
        {confirm?.kind === "vote" ? (
          <p>
            Vote for “{confirm.title}” with your full share (
            {formatEthWei(voterWeight.toString())} ETH)? This can't be changed or split.
          </p>
        ) : null}
        {confirm?.kind === "abstain" ? (
          <p>
            Abstain with your full share ({formatEthWei(voterWeight.toString())} ETH)? You count
            toward turnout, but not for any proposal. This can't be changed.
          </p>
        ) : null}
        {confirm?.kind === "propose" ? (
          <>
            <p>
              Submit “{confirm.title}” proposing the whole loop balance (
              {formatEthWei(loop.balance.toString())} ETH) to {shortHex(confirm.recipient, 6, 4)}?
            </p>
            <p>
              One proposal per minter. It can't be edited. If the recipient never accepts, you
              can't submit another. Check the address twice.
            </p>
          </>
        ) : null}
      </ConfirmDialog>
    </section>
  );
}

/** Plain-words guide shown before proposals open and to wallets that can't propose yet. */
function ProposalGuide() {
  return (
    <div className="mt-3 text-sm text-muted">
      <p>
        Who can propose: original minters who paid a mint price in this loop. Each gets{" "}
        <strong className="text-bone">one proposal</strong> for the whole loop balance, and the
        recipient must accept it on-chain before voting — if they never accept, that proposal
        can't be replaced. Free mints and second-hand seals carry no share.
      </p>
      <p className="mt-2">The proposal form will ask for:</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li>
          <strong className="text-bone">Title</strong> — what this loop should fund
        </li>
        <li>
          <strong className="text-bone">Category</strong> — artist, builder, researcher,
          experiment, infrastructure, or unusual
        </li>
        <li>
          <strong className="text-bone">Recipient address</strong> — the wallet that would receive
          the whole balance and must accept first
        </li>
        <li>
          <strong className="text-bone">Statement</strong> — what the recipient will do with it
        </li>
        <li>
          <strong className="text-bone">Link</strong> (optional) — a page with more detail
        </li>
      </ul>
      <p className="mt-2">
        Proposals run for 3 days, then voting for 5 days, then a 2-day wait before the keeper
        releases the payment automatically.
      </p>
    </div>
  );
}

function ProposeForm({
  loopId,
  busy,
  onPropose,
}: {
  loopId: number;
  busy: boolean;
  onPropose: (data: Hex, recipient: string, title: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [recipient, setRecipient] = useState("");
  const [url, setUrl] = useState("");
  const [category, setCategory] = useState(3);
  const [formNote, setFormNote] = useState<string | null>(null);

  const inputClass =
    "min-h-12 w-full border border-line bg-bg px-3 text-bone placeholder:text-muted";
  const labelClass = "block font-mono text-xs uppercase tracking-widest text-muted";

  return (
    <form
      className="mt-6 grid gap-4 border-t border-line pt-6"
      onSubmit={(event) => {
        event.preventDefault();
        const to = recipient.trim();
        if (!isAddress(to) || /^0x0{40}$/i.test(to)) {
          setFormNote(
            "Enter a real recipient address (not the zero address — nobody could accept, and your one proposal would be burned).",
          );
          return;
        }
        if (byteLength(title.trim()) === 0 || byteLength(title.trim()) > 64) {
          setFormNote(`Title must be 1–64 bytes (now ${byteLength(title.trim())}). Emoji and accents count as more than one byte.`);
          return;
        }
        if (byteLength(description.trim()) === 0 || byteLength(description.trim()) > 280) {
          setFormNote(`Description must be 1–280 bytes (now ${byteLength(description.trim())}).`);
          return;
        }
        if (byteLength(url.trim()) > 120) {
          setFormNote(`Link must be at most 120 bytes (now ${byteLength(url.trim())}).`);
          return;
        }
        setFormNote(null);
        onPropose(
          encodePropose({
            loopId,
            recipient: to,
            category,
            title: title.trim(),
            description: description.trim(),
            url: url.trim(),
          }),
          to,
          title.trim(),
        );
      }}
    >
      <p className="text-sm text-muted">
        You originally minted a seal in this loop and paid, so you can submit one proposal for the
        whole balance. It can't be edited.
      </p>
      <div>
        <label htmlFor="proposal-category" className={labelClass}>
          Category
        </label>
        <select
          id="proposal-category"
          className={cn(inputClass, "mt-1")}
          value={category}
          onChange={(event) => setCategory(Number(event.target.value))}
        >
          {CHAIN_CATEGORIES.map((label, index) => (
            <option key={label} value={index}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="proposal-recipient" className={labelClass}>
          Recipient address
        </label>
        <input
          id="proposal-recipient"
          className={cn(inputClass, "mt-1 font-mono")}
          placeholder="0x…"
          autoComplete="off"
          spellCheck={false}
          value={recipient}
          onChange={(event) => setRecipient(event.target.value)}
        />
        <p className="mt-1 text-xs text-muted">
          This wallet must accept the proposal on-chain before voting. Check the address twice.
        </p>
      </div>
      <div>
        <label htmlFor="proposal-title" className={labelClass}>
          Title · {byteLength(title.trim())}/64 bytes
        </label>
        <input
          id="proposal-title"
          className={cn(inputClass, "mt-1")}
          placeholder="What should this loop fund?"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="proposal-description" className={labelClass}>
          Description · {byteLength(description.trim())}/280 bytes
        </label>
        <textarea
          id="proposal-description"
          className="mt-1 min-h-24 w-full border border-line bg-bg px-3 py-2 text-bone placeholder:text-muted"
          placeholder="What will the recipient do with the whole balance?"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="proposal-url" className={labelClass}>
          Link (optional) · {byteLength(url.trim())}/120 bytes
        </label>
        <input
          id="proposal-url"
          className={cn(inputClass, "mt-1")}
          placeholder="https://…"
          inputMode="url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </div>
      {formNote ? (
        <p role="alert" className="text-sm text-gold">
          {formNote}
        </p>
      ) : null}
      <button type="submit" className={buttonClass("primary")} disabled={busy}>
        Review proposal
      </button>
    </form>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="font-mono text-xs uppercase tracking-widest text-muted">{label}</dt>
      <dd className="mt-1 break-all font-mono text-sm text-bone">{value}</dd>
    </div>
  );
}

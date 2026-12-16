import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { OuroMark, isRevealed, RevealedSeal } from "@/components/mark";
import { ProcessRail, Ring } from "@/components/ring";
import { CopyButton, buttonClass } from "@/components/ui";
import { NetworkPill, sendChainTransaction, useWallet } from "@/components/wallet";
import { cn } from "@/lib/cn";
import {
  formatDuration,
  formatEthExact,
  formatEthWei,
  formatInt,
  formatRate,
  formatToll,
  padId,
  shortHex,
} from "@/lib/ouroboros/format";
import {
  estimateGasWei,
  mintCalldata,
  readChainHead,
  readClaimable,
  readDiscovererOf,
  readOwnerOf,
  readQuoteToll,
  sealLogMatches,
  waitForReceipt,
  withdrawClaimCalldata,
  type TollQuote,
} from "@/lib/ouroboros/chain";
import {
  MAX_SUPPLY,
  expectedAttempts,
  generationOf,
  leadingZeroBitsHex,
  type Hex,
  type SearchProgress,
} from "@/lib/ouroboros/protocol";
import { startSolver, type SolverHandle } from "@/lib/ouroboros/solver";
import { useChamber, type Discovery } from "@/lib/ouroboros/store";
import {
  CONTRACT_ADDRESS,
  FAUCET_URL,
  IS_MAINNET,
  ROBINHOOD,
  SETTLEMENT_CHAIN_ID,
  TREASURY_ADDRESS,
  explorerAddressUrl,
  explorerTxUrl,
  quoteOpen,
  type CoilHead,
} from "@/lib/ouroboros/wick";

type Phase = "idle" | "searching" | "found" | "minting" | "claimed";

type Pending = {
  tokenId: number;
  generation: number;
  difficulty: number;
  challenge: Hex;
  origin: number;
  nonce: string;
  attempts: number;
  elapsedMs: number;
  embryo: Hex;
  dna: Hex;
  echo: Hex;
  extraZeros: number;
  finder: Hex;
  txHash: string | null;
};

const PENDING_KEY = "ouroboros-pending-v2";
const RACE_NOTE =
  "Someone else minted that seal first. Your proof was real — it just arrived second, and the puzzle has already changed. Nothing was charged for the search.";
const RACE_WARNING =
  "This is a race. Anyone can find a valid proof for the same seal. Only the first confirmed mint keeps it — and a proof visible in a pending transaction can be copied by someone faster. Mint promptly after finding, and don't share your proof before it confirms.";

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Pending;
    if (!parsed || typeof parsed.tokenId !== "number" || !parsed.finder) return null;
    return parsed;
  } catch {
    return null;
  }
}

function savePending(pending: Pending) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    /* private mode */
  }
}

function clearPending() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* private mode */
  }
}


function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="font-mono text-xs uppercase tracking-widest text-muted">{label}</p>
      <p className="mt-1 font-mono text-lg tabular-nums text-bone">{value}</p>
    </div>
  );
}

export function Discover() {
  const ready = useChamber((state) => state.ready);
  const discoveries = useChamber((state) => state.discoveries);
  const storeHead = useChamber((state) => state.head);
  const address = useWallet((state) => state.address);
  const chainId = useWallet((state) => state.chainId);
  const balanceWei = useWallet((state) => state.balanceWei);

  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<(SearchProgress & { workers: number }) | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [claimed, setClaimed] = useState<Pending | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chainHead, setChainHead] = useState<CoilHead | null>(null);
  const [quote, setQuote] = useState<TollQuote | null>(null);
  const [gasWei, setGasWei] = useState<bigint | null>(null);
  const [claimable, setClaimable] = useState<bigint>(0n);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmStartedAt, setConfirmStartedAt] = useState<number | null>(null);
  const [checkingNow, setCheckingNow] = useState(false);
  const solverRef = useRef<SolverHandle | null>(null);
  const snapRef = useRef<{ tokenId: number; challenge: Hex } | null>(null);
  const mintingRef = useRef(false);
  const resumedRef = useRef(false);
  const confirmingRef = useRef<Set<string>>(new Set());
  const wakeConfirmRef = useRef<(() => void) | null>(null);

  const pinned = CONTRACT_ADDRESS !== null;
  const head: CoilHead = chainHead ?? {
    nextId: storeHead.nextId,
    challenge: storeHead.challenge,
    anchorMotes: storeHead.anchorMotes,
    lastMintMs: storeHead.lastMintMs,
    minted: storeHead.minted,
  };
  const open = quoteOpen(head, nowMs);
  const walletReady = address !== null && chainId === SETTLEMENT_CHAIN_ID;
  const needsSwitch = address !== null && chainId !== SETTLEMENT_CHAIN_ID;
  const cents = quote?.cents ?? open.tollCents;
  const requiredWei = quote?.requiredWei ?? null;

  const refreshChain = useCallback(async () => {
    if (!CONTRACT_ADDRESS) return;
    try {
      const [nextHead, nextQuote] = await Promise.all([
        readChainHead(CONTRACT_ADDRESS),
        readQuoteToll(CONTRACT_ADDRESS),
      ]);
      setChainHead(nextHead);
      setQuote(nextQuote);
    } catch {
      /* keep last known head; submit re-reads fresh anyway */
    }
  }, []);

  useEffect(() => {
    void refreshChain();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshChain();
    }, 4000);
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(tick);
    };
  }, [refreshChain]);

  useEffect(() => {
    if (!address || !CONTRACT_ADDRESS) {
      setClaimable(0n);
      return;
    }
    let live = true;
    void readClaimable(address, CONTRACT_ADDRESS)
      .then((value) => {
        if (live) setClaimable(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [address, phase]);

  const stopSearch = useCallback(() => {
    solverRef.current?.stop();
    solverRef.current = null;
    snapRef.current = null;
  }, []);

  useEffect(() => stopSearch, [stopSearch]);

  // Challenge moved under a search or an unsent proof: stop honestly.
  useEffect(() => {
    if (phase === "searching" && snapRef.current) {
      if (
        open.tokenId !== snapRef.current.tokenId ||
        open.challenge.toLowerCase() !== snapRef.current.challenge.toLowerCase()
      ) {
        stopSearch();
        setPhase("idle");
        setProgress(null);
        setNote(RACE_NOTE);
        return;
      }
      solverRef.current?.setBits(open.bits);
    }
    if (
      phase === "found" &&
      pending &&
      !pending.txHash &&
      (pending.tokenId !== open.tokenId ||
        pending.challenge.toLowerCase() !== open.challenge.toLowerCase())
    ) {
      clearPending();
      setPending(null);
      setPhase("idle");
      setNote(RACE_NOTE);
    }
  }, [open.bits, open.challenge, open.tokenId, pending, phase, stopSearch]);

  const confirmBroadcast = useCallback(
    async (proof: Pending) => {
      if (!proof.txHash || !CONTRACT_ADDRESS) return;
      const txHash = proof.txHash;
      // One confirmation loop per transaction, however often this is called
      // (submit, reload-resume, Check again). It runs on plain RPC reads, so
      // disconnecting the wallet never stops it.
      if (confirmingRef.current.has(txHash)) {
        wakeConfirmRef.current?.();
        return;
      }
      confirmingRef.current.add(txHash);
      setPhase("minting");
      setConfirmStartedAt((prev) => prev ?? Date.now());
      const startedAt = Date.now();
      let delayMs = 3_000;
      try {
        for (;;) {
          const receipt = await waitForReceipt(txHash, {
            confirmations: 2,
            timeoutMs: 20_000,
            pollMs: 1_500,
          });
          if (receipt && receipt.status !== "0x1") {
            clearPending();
            setPending(null);
            setPhase("idle");
            setNote(
              "That mint did not go through — someone else may have confirmed first. You paid gas only; no mint price was taken. Search for the next seal.",
            );
            void refreshChain();
            return;
          }
          if (
            receipt &&
            sealLogMatches(receipt.logs, proof.tokenId, proof.finder, CONTRACT_ADDRESS)
          ) {
            clearPending();
            setClaimed(proof);
            setPending(null);
            setPhase("claimed");
            setNote(null);
            void refreshChain();
            void useWallet.getState().refresh();
            return;
          }
          // Receipt missing, or confirmed without our mint log: ask the
          // contract who discovered/owns this seal instead of stranding.
          const [discoverer, owner, freshHead] = await Promise.all([
            readDiscovererOf(proof.tokenId, CONTRACT_ADDRESS),
            readOwnerOf(proof.tokenId, CONTRACT_ADDRESS),
            readChainHead(CONTRACT_ADDRESS).catch(() => null),
          ]);
          if (freshHead) setChainHead(freshHead);
          const mintedPast =
            freshHead !== null && freshHead.minted >= proof.tokenId;
          const winner = discoverer ?? (mintedPast ? owner : null);
          if (winner && winner.toLowerCase() === proof.finder.toLowerCase()) {
            clearPending();
            setClaimed(proof);
            setPending(null);
            setPhase("claimed");
            setNote(null);
            void refreshChain();
            void useWallet.getState().refresh();
            return;
          }
          if (winner && mintedPast) {
            clearPending();
            setPending(null);
            setPhase("idle");
            setNote(RACE_NOTE);
            void refreshChain();
            return;
          }
          const elapsedSec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
          setNote(
            elapsedSec > 180
              ? `Still confirming after ${elapsedSec}s — this is taking longer than usual. Check the transaction on the explorer; if your wallet offers speed-up, you can use it. This page keeps checking either way.`
              : `Still confirming — checking the chain every few seconds (${elapsedSec}s so far). Reloading or disconnecting is safe; this keeps checking.`,
          );
          // Interruptible wait: Check again wakes the loop immediately.
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, delayMs);
            wakeConfirmRef.current = () => {
              window.clearTimeout(timer);
              resolve();
            };
          });
          wakeConfirmRef.current = null;
          delayMs = Math.min(10_000, Math.round(delayMs * 1.5));
        }
      } finally {
        confirmingRef.current.delete(txHash);
        wakeConfirmRef.current = null;
        setConfirmStartedAt(null);
        setCheckingNow(false);
        setBusy(false);
      }
    },
    [refreshChain],
  );

  const checkAgain = useCallback(() => {
    setCheckingNow(true);
    setNote("Checking the chain again now…");
    if (wakeConfirmRef.current) {
      wakeConfirmRef.current();
    } else if (pending?.txHash) {
      void confirmBroadcast(pending);
    }
    window.setTimeout(() => setCheckingNow(false), 2_500);
  }, [confirmBroadcast, pending]);

  // Resume a persisted proof / broadcast after reload.
  useEffect(() => {
    if (resumedRef.current || !ready) return;
    resumedRef.current = true;
    const saved = loadPending();
    if (!saved) return;
    if (saved.txHash) {
      setPending(saved);
      void confirmBroadcast(saved);
      return;
    }
    setPending(saved);
    setPhase("found");
  }, [ready, confirmBroadcast]);

  async function start() {
    if (!CONTRACT_ADDRESS) {
      setNote("Contract not pinned yet — minting is disabled until the official contract address is published here.");
      return;
    }
    const wallet = useWallet.getState();
    if (!wallet.address) {
      setNote("Connect a wallet first. You'll need a little ETH for gas — even when the mint price is free.");
      return;
    }
    if (wallet.chainId !== SETTLEMENT_CHAIN_ID) {
      setNote(`Switch your wallet to ${ROBINHOOD.chainName} before searching. Nothing has been sent.`);
      return;
    }
    if (wallet.balanceWei === 0n) {
      setNote(
        IS_MAINNET
          ? "This wallet has no ETH on Robinhood Chain, so it cannot pay gas. Searching now would waste the race — fund the wallet first."
          : "This wallet has no testnet ETH for gas. Use the faucet first, then search.",
      );
      return;
    }
    setNote(null);
    setClaimed(null);
    setProgress(null);
    let freshHead = head;
    try {
      const [nextHead, nextQuote] = await Promise.all([
        readChainHead(CONTRACT_ADDRESS),
        readQuoteToll(CONTRACT_ADDRESS),
      ]);
      freshHead = nextHead;
      setChainHead(nextHead);
      setQuote(nextQuote);
    } catch {
      setNote("The chain could not be read just now. Wait a moment and search again — starting on a stale puzzle wastes the race.");
      return;
    }
    const freshOpen = quoteOpen(freshHead, Date.now());
    if (freshOpen.soldOut) {
      setNote("All 10,000 seals are minted. The collection is complete.");
      return;
    }
    snapRef.current = { tokenId: freshOpen.tokenId, challenge: freshOpen.challenge };
    setPhase("searching");
    const finder = wallet.address;
    const solver = startSolver({
      challenge: freshOpen.challenge,
      tokenId: freshOpen.tokenId,
      generation: freshOpen.generation,
      bits: freshOpen.bits,
      onProgress: (p) => setProgress(p),
    });
    solverRef.current = solver;
    const hit = await solver.done;
    if (solverRef.current === solver) solverRef.current = null;
    if (hit === "stopped") {
      if (snapRef.current) {
        snapRef.current = null;
        setPhase("idle");
        setProgress(null);
      }
      return;
    }
    snapRef.current = null;
    const proof: Pending = {
      tokenId: freshOpen.tokenId,
      generation: freshOpen.generation,
      difficulty: freshOpen.bits,
      challenge: freshOpen.challenge,
      origin: hit.origin,
      nonce: String(hit.nonce),
      attempts: hit.attempts,
      elapsedMs: Math.round(hit.elapsedMs),
      embryo: hit.embryo,
      dna: hit.dna,
      echo: hit.echo,
      extraZeros: hit.extraZeros,
      finder,
      txHash: null,
    };
    savePending(proof);
    setPending(proof);
    setPhase("found");
    setNote(`Proof found for Seal #${padId(proof.tokenId)} — now mint it before someone else does.`);
    void refreshChain();
  }

  async function submitClaim() {
    if (mintingRef.current || !pending || pending.txHash) return;
    if (!CONTRACT_ADDRESS) {
      setNote("Contract not pinned yet — minting is disabled.");
      return;
    }
    const wallet = useWallet.getState();
    if (!wallet.address || wallet.chainId !== SETTLEMENT_CHAIN_ID) {
      setNote(`Connect a wallet on ${ROBINHOOD.chainName} to mint. Nothing was sent.`);
      return;
    }
    if (wallet.address.toLowerCase() !== pending.finder.toLowerCase()) {
      setNote(
        "This proof was found with a different wallet account. Switch back to that account to mint it — the original minter is recorded from the minting wallet.",
      );
      return;
    }
    mintingRef.current = true;
    setBusy(true);
    try {
      // Fresh head + contract price immediately before signing.
      const [freshHead, freshQuote] = await Promise.all([
        readChainHead(CONTRACT_ADDRESS),
        readQuoteToll(CONTRACT_ADDRESS),
      ]);
      setChainHead(freshHead);
      setQuote(freshQuote);
      if (
        freshHead.nextId !== pending.tokenId ||
        freshHead.challenge.toLowerCase() !== pending.challenge.toLowerCase()
      ) {
        clearPending();
        setPending(null);
        setPhase("idle");
        setNote(RACE_NOTE);
        return;
      }
      if (leadingZeroBitsHex(pending.echo) < freshQuote.bits) {
        setNote(
          `Difficulty rose to ${freshQuote.bits} bits while you waited, and this proof no longer clears it. Search again — the new bar is shown on the card.`,
        );
        clearPending();
        setPending(null);
        setPhase("idle");
        return;
      }
      if (quote && freshQuote.requiredWei !== quote.requiredWei) {
        setNote(
          `The mint price just updated to ${formatToll(freshQuote.cents)} (${formatEthExact(freshQuote.requiredWei)} ETH). Review the card, then tap Mint again — you will never be charged more than the price shown.`,
        );
        return;
      }
      const data = mintCalldata(BigInt(pending.nonce));
      const gas = await estimateGasWei({
        from: wallet.address,
        to: CONTRACT_ADDRESS,
        data,
        valueWei: freshQuote.requiredWei,
      });
      setGasWei(gas);
      if (
        wallet.balanceWei !== null &&
        gas !== null &&
        wallet.balanceWei < freshQuote.requiredWei + gas
      ) {
        setNote(
          `Not enough ETH: price ${formatEthExact(freshQuote.requiredWei)} + est. gas ${formatEthWei(gas.toString())} is more than this wallet holds. Nothing was sent.`,
        );
        return;
      }
      const hash = await sendChainTransaction({
        from: wallet.address,
        to: CONTRACT_ADDRESS,
        data,
        valueWei: freshQuote.requiredWei.toString(),
        // Explicit buffer: estimation drift reverted a live testnet mint.
        gasLimit: 450_000,
      });
      const sent: Pending = { ...pending, txHash: hash };
      savePending(sent);
      setPending(sent);
      setNote("Transaction sent. The seal is yours only when it confirms.");
      await confirmBroadcast(sent);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "The mint was not sent.");
    } finally {
      mintingRef.current = false;
      setBusy(false);
    }
  }

  async function withdrawClaimable() {
    if (!address || !CONTRACT_ADDRESS || claimable === 0n) return;
    setBusy(true);
    try {
      const hash = await sendChainTransaction({
        from: address,
        to: CONTRACT_ADDRESS,
        data: withdrawClaimCalldata(),
        valueWei: "0",
      });
      setNote("Withdrawal sent. Waiting for confirmation…");
      const receipt = await waitForReceipt(hash, { confirmations: 2 });
      if (receipt?.status === "0x1") {
        setClaimable(0n);
        setNote("Withdrawn. The ETH is in your wallet.");
        void useWallet.getState().refresh();
      } else if (receipt) {
        setNote("The withdrawal did not go through. Your claimable balance is unchanged.");
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : "The withdrawal was not sent.");
    } finally {
      setBusy(false);
    }
  }

  const step = phase === "searching" || phase === "idle" ? 0 : phase === "found" ? 1 : 2;
  const priceLabel = cents <= 0 ? "Free" : formatToll(cents);
  const ethLabel =
    requiredWei === null
      ? "—"
      : requiredWei === 0n
        ? "0 ETH"
        : `${formatEthExact(requiredWei)} ETH`;

  const mainCta = (() => {
    if (!pinned)
      return { label: "Contract not pinned yet", disabled: true, action: () => undefined };
    if (open.soldOut) return { label: "All 10,000 minted", disabled: true, action: () => undefined };
    if (phase === "searching")
      return {
        label: "Stop search",
        disabled: false,
        action: () => {
          stopSearch();
          setPhase("idle");
          setProgress(null);
          setNote("Search stopped. Nothing was sent and nothing was charged.");
        },
      };
    if (phase === "found" && pending)
      return {
        label: busy
          ? "Checking price…"
          : `Mint Seal #${padId(pending.tokenId)} · ${priceLabel}${cents > 0 ? ` (${ethLabel})` : ""} + gas`,
        disabled: busy,
        action: () => void submitClaim(),
      };
    if (phase === "minting")
      return {
        label: checkingNow ? "Checking…" : "Check again",
        disabled: false,
        action: () => checkAgain(),
      };
    if (phase === "claimed")
      return {
        label: `Search for Seal #${padId(open.tokenId)}`,
        disabled: false,
        action: () => void start(),
      };
    if (!address)
      return {
        label: "Connect wallet",
        disabled: false,
        action: () => useWallet.getState().openPicker(),
      };
    if (needsSwitch)
      return {
        label: `Switch to ${ROBINHOOD.chainName}`,
        disabled: false,
        action: () => void useWallet.getState().switchChain(),
      };
    return {
      label: `Start searching for Seal #${padId(open.tokenId)}`,
      disabled: false,
      action: () => void start(),
    };
  })();

  return (
    <div className="mx-auto max-w-6xl px-4 pb-28 pt-6 sm:pt-10 lg:pb-10">
      <div className="grid items-start gap-8 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <p className="font-mono text-xs uppercase tracking-widest text-muted">
            10,000 seals · Robinhood Chain{IS_MAINNET ? "" : " testnet"}
          </p>
          <h1 className="mt-3 font-display text-4xl leading-tight text-bone sm:text-5xl">
            You don't pick a picture.
            <span className="mt-1 block italic text-mist">
              You find the seal, then you mint it.
            </span>
          </h1>
          <p className="mt-4 max-w-xl text-lg text-muted">
            10,000 seals. None of them exist until someone finds them. Your browser runs a
            proof-of-work search — crack the puzzle and the next seal is yours to mint, recorded
            to you forever. Every seal stays sealed until the last one mints, then all 10,000
            reveal at once. And 40% of every mint pools into The Loop, where minters vote it to
            one recipient. The first 20 seals are free.
          </p>
          {!IS_MAINNET ? (
            <p className="mt-3 max-w-xl text-sm text-gold">
              This is a testnet rehearsal. Nothing here is for sale and testnet ETH has no real
              value.
            </p>
          ) : null}
          <div className="mt-6">
            <ProcessRail step={step} />
          </div>
          <div className="mt-6 hidden lg:block">
            <Ring
              ready={ready}
              discovered={head.minted}
              focusId={open.tokenId}
              searching={phase === "searching"}
              scan={phase === "searching" ? (progress?.attempts ?? 0) : null}
            />
          </div>
          {discoveries.length > 0 ? (
            <p className="mt-4 hidden font-mono text-xs text-muted lg:block">
              Recent:{" "}
              {discoveries
                .slice(-5)
                .reverse()
                .map((d) => `#${padId(d.tokenId)}`)
                .join(" · ")}
            </p>
          ) : null}
        </div>

        <section
          aria-label="Mint"
          className="border border-line bg-surface p-5 sm:p-6 lg:col-span-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-xs uppercase tracking-widest text-gold">
              {open.soldOut ? "Collection complete" : `Now minting · Seal #${padId(open.tokenId)}`}
            </p>
            <NetworkPill />
          </div>
          <p className="mt-1 font-mono text-sm text-muted">
            Chapter {open.generation} of 5 · {head.minted.toLocaleString("en-US")} / 10,000 minted
          </p>

          <div className="mt-4 grid gap-5 sm:grid-cols-2">
            <div className="mx-auto w-full max-w-[220px]">
              <OuroMark tokenId={open.soldOut ? undefined : open.tokenId} chapter={open.generation} />
              <p className="mt-2 text-center text-xs text-muted">
                Covered artwork. Reveals when the collection mints out.
              </p>
            </div>
            <div className="space-y-4">
              <div>
                <p className="font-mono text-xs uppercase tracking-widest text-muted">Mint price</p>
                <p className="mt-1 font-display text-3xl text-bone">
                  {priceLabel}
                  <span className="ml-2 font-mono text-sm text-muted">
                    {pinned ? `${ethLabel} + gas` : "price set by contract at mint"}
                  </span>
                </p>
                <p className="mt-1 text-sm text-muted">
                  {cents <= 0
                    ? "Free for this seal. You still pay network gas."
                    : "One payment in ETH. 40% stays in The Loop; 60% goes to the treasury. Nothing added on top."}
                  {gasWei !== null ? ` Est. gas ${formatEthWei(gasWei.toString())} ETH.` : ""}
                </p>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-widest text-muted">
                  Search difficulty (heat)
                </p>
                <p className="mt-1 font-mono text-lg text-bone">
                  {open.bits} bits · ≈1 in {formatInt(expectedAttempts(open.bits))} tries
                </p>
                <p className="mt-1 text-sm text-muted">
                  Busy minting makes the search harder (up to 20 bits); quiet makes it easier
                  again.
                </p>
              </div>
            </div>
          </div>

          {claimable > 0n ? (
            <div className="mt-5 border border-gold bg-ink p-4">
              <p className="text-sm text-bone">
                You have {formatEthExact(claimable)} ETH waiting to withdraw (a refund or Loop
                payment that could not be sent directly).
              </p>
              <button
                type="button"
                className={cn(buttonClass("gold"), "mt-3 w-full")}
                disabled={busy}
                onClick={() => void withdrawClaimable()}
              >
                Withdraw {formatEthExact(claimable)} ETH
              </button>
            </div>
          ) : null}

          {phase === "searching" ? (
            <div className="mt-5 border border-gold bg-ink p-4">
              <p className="font-mono text-xs uppercase tracking-widest text-gold">
                Searching
              </p>
              <p aria-hidden="true" className="mt-2 font-display text-5xl tabular-nums text-bone">
                {formatInt(progress?.attempts ?? 0)}
              </p>
              <p className="font-mono text-xs uppercase tracking-widest text-muted">tries so far</p>
              <div className="mt-4 grid grid-cols-2 gap-4">
                <Stat label="Speed" value={formatRate(progress?.rate ?? 0)} />
                <Stat label="Elapsed" value={formatDuration(progress?.elapsedMs ?? 0)} />
                <Stat
                  label="Best so far"
                  value={`${progress?.bestBits ?? 0} / ${open.bits} bits`}
                />
                <Stat
                  label="Typical wait"
                  value={
                    progress && progress.rate > 0
                      ? `≈${formatDuration((expectedAttempts(open.bits) / progress.rate) * 1000)}`
                      : "—"
                  }
                />
              </div>
              <p className="mt-3 text-sm text-muted">
                There's no progress bar — each try is a fresh coin flip. It can take seconds or
                much longer. Keep this tab open; searching uses battery/CPU like a game would.
              </p>
            </div>
          ) : null}

          {phase === "found" && pending ? (
            <div className="mt-5 border border-verde bg-ink p-4">
              <p className="font-display text-2xl text-bone">
                Proof found for Seal #{padId(pending.tokenId)}
              </p>
              <p className="mt-2 text-sm text-muted">
                Found in {formatInt(pending.attempts)} tries ({formatDuration(pending.elapsedMs)}).
                Finding the proof doesn't reserve the seal — mint promptly. Exact price is
                re-checked with the contract before your wallet opens.
              </p>
              <div className="mt-3 grid grid-cols-2 gap-4">
                <Stat label="Mint price" value={`${priceLabel} · ${ethLabel}`} />
                <Stat label="Plus" value="network gas" />
              </div>
            </div>
          ) : null}

          {phase === "minting" && pending?.txHash ? (
            <div className="mt-5 border border-line bg-ink p-4">
              <p className="text-bone">
                <span
                  aria-hidden="true"
                  className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-gold border-t-transparent align-[-2px]"
                />
                Confirming on chain… checking every few seconds
                {confirmStartedAt
                  ? ` (${Math.max(0, Math.round((nowMs - confirmStartedAt) / 1000))}s)`
                  : ""}
                . The seal is yours only when it confirms.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className={buttonClass("ghost")}
                  onClick={() => checkAgain()}
                >
                  {checkingNow ? "Checking…" : "Check again"}
                </button>
              </div>
              <a
                className="mt-2 inline-flex min-h-11 items-center font-mono text-xs uppercase tracking-widest text-gold underline"
                href={explorerTxUrl(pending.txHash)}
                target="_blank"
                rel="noreferrer"
              >
                Watch it on the explorer ↗
              </a>
            </div>
          ) : null}

          {phase === "claimed" && claimed ? (
            <div className="mt-5 border border-verde bg-ink p-4">
              <p className="font-display text-2xl text-bone">
                Seal #{padId(claimed.tokenId)} is yours.
              </p>
              <p className="mt-2 text-sm text-muted">
                You are recorded as its original minter. That never changes, even if you sell it.
                Artwork stays covered until the collection mints out.
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <Link
                  to="/token/$id"
                  params={{ id: String(claimed.tokenId) }}
                  className={buttonClass("ghost")}
                >
                  View seal
                </Link>
                {claimed.txHash ? (
                  <a
                    className={buttonClass("ghost")}
                    href={explorerTxUrl(claimed.txHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Mint transaction ↗
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          <button
            type="button"
            className={cn(buttonClass(phase === "found" ? "gold" : "primary"), "mt-5 w-full text-base")}
            disabled={mainCta.disabled}
            onClick={mainCta.action}
          >
            {mainCta.label}
          </button>

          {!pinned ? (
            <p className="mt-3 text-sm text-gold">
              Contract not pinned yet. Minting stays disabled until the official contract address
              is published on this page — never mint from a contract address sent to you elsewhere.
            </p>
          ) : null}
          {address && balanceWei === 0n ? (
            <p className="mt-3 text-sm text-gold">
              This wallet has no ETH on {ROBINHOOD.chainName}. Even a free mint needs gas.{" "}
              {FAUCET_URL ? (
                <a className="underline" href={FAUCET_URL} target="_blank" rel="noreferrer">
                  Get testnet ETH
                </a>
              ) : (
                "Bridge or buy ETH on Robinhood Chain first."
              )}
            </p>
          ) : null}
          {!walletReady && phase === "idle" ? (
            <p className="mt-3 text-sm text-muted">
              You'll need a wallet on {ROBINHOOD.chainName} and a little ETH for gas — even when
              the mint price is free.
            </p>
          ) : null}

          <p className="mt-4 border-l-2 border-gold pl-3 text-sm text-muted">{RACE_WARNING}</p>

          <div aria-live="polite" role="status">
            {note ? <p className="mt-4 text-sm text-gold">{note}</p> : null}
          </div>

          <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-4 font-mono text-xs text-muted">
            {CONTRACT_ADDRESS ? (
              <a
                className="underline decoration-line underline-offset-4 hover:text-bone"
                href={explorerAddressUrl(CONTRACT_ADDRESS)}
                target="_blank"
                rel="noreferrer"
              >
                Contract {shortHex(CONTRACT_ADDRESS, 6, 4)} ↗
              </a>
            ) : (
              <span>Contract not pinned yet</span>
            )}
            <a
              className="underline decoration-line underline-offset-4 hover:text-bone"
              href="https://x.com/ouroboroNF"
              target="_blank"
              rel="noreferrer"
            >
              @ouroboroNF ↗
            </a>
          </div>

        </section>
      </div>

      <section className="mt-12 grid gap-4 sm:grid-cols-3" aria-label="How it works">
        {[
          {
            title: "1 · Search (free)",
            body: "Your browser tries numbers until one produces a proof that clears the current difficulty. No wallet signature, no charge.",
          },
          {
            title: "2 · Find the proof",
            body: "The proof determines your seal's identity and artwork. It does not reserve the seal — anyone else can find a proof too.",
          },
          {
            title: "3 · Mint (one transaction)",
            body: "You pay the mint price + gas once. 40% stays in The Loop, 60% goes to the treasury. First confirmed mint keeps the seal.",
          },
        ].map((card) => (
          <article key={card.title} className="border border-line bg-surface p-5">
            <h2 className="font-display text-xl text-bone">{card.title}</h2>
            <p className="mt-2 text-sm text-muted">{card.body}</p>
          </article>
        ))}
      </section>

      <section className="mt-8 grid gap-4 lg:grid-cols-2">
        <article className="border border-line bg-surface p-5">
          <h2 className="font-display text-2xl text-bone">Price &amp; heat</h2>
          <p className="mt-2 text-sm text-muted">
            The first 20 seals are free. After that, the base price rises by 1 cent every 20 seals
            minted. When minting is busy, “heat” can push the price a little higher and the search
            harder; when it's quiet, heat cools and both settle back — never below the base price.
            The contract quotes the exact ETH amount before you sign; you will never be charged
            more than the price shown.
          </p>
        </article>
        <article className="border border-line bg-surface p-5">
          <h2 className="font-display text-2xl text-bone">The Loop</h2>
          <p className="mt-2 text-sm text-muted">
            Every group of 500 seals forms a Loop. 40% of its mint prices stay in the contract.
            Original minters who paid then propose and vote on one recipient for the whole balance.
            Selling your seal does not move your voting share.{" "}
            <Link to="/loop" className="text-mist underline underline-offset-4">
              See The Loop
            </Link>
          </p>
        </article>
      </section>

      <MechanismShowcase />

      {address ? <YourMints address={address} discoveries={discoveries} totalMinted={head.minted} /> : null}

      {/* Sticky mobile CTA: the race button is always thumb-reachable. */}
      <div className="sticky-cta fixed inset-x-0 bottom-0 z-20 border-t border-line bg-bg/95 px-4 pt-3 backdrop-blur-md lg:hidden">
        <button
          type="button"
          className={cn(buttonClass(phase === "found" ? "gold" : "primary"), "w-full text-base")}
          disabled={mainCta.disabled}
          onClick={mainCta.action}
        >
          {mainCta.label}
        </button>
      </div>
    </div>
  );
}

function MechanismShowcase() {
  const stats: Array<[string, string]> = [
    ["10,000", "seals, found one at a time"],
    ["65,536", "average tries at opening difficulty"],
    ["16 → 20", "bits of heat as minting heats up"],
    ["5 × 2,000", "chapters, each harder than the last"],
    ["20 loops", "of 500 seals, 40% pooled in each"],
    ["1", "seal open at a time — first confirmed mint keeps it"],
  ];
  const cards: Array<[string, string, string]> = [
    [
      "01 · The search is the mint",
      "Every seal begins as a puzzle only one browser can crack first. Yours tries tens of thousands of numbers a second, hunting for the rare one the contract accepts. Each extra bit of difficulty doubles the hunt — 16 bits averages 65,536 tries, 20 bits over a million.",
      "2¹⁶ = 65,536 · 2²⁰ = 1,048,576",
    ],
    [
      "02 · Heat you can feel",
      "Every mint stokes the fire: difficulty climbs toward 20 bits while the chain is busy, then cools when it goes quiet. Five chapters of 2,000 seals raise the floor as the collection grows, so late seals are genuinely harder-won than early ones.",
      "16 bits open · 20 bits ceiling · 14-bit floor",
    ],
    [
      "03 · One seal at a time",
      "There is never a menu of seals to choose from. Exactly one puzzle is open, everyone hunting is racing for the same seal, and the first confirmed mint closes it and opens the next. 40% of every mint pools into The Loop, where minters vote it to one recipient.",
      "1 open seal · 20 loops · 40% pooled",
    ],
    [
      "04 · Sealed until the end",
      "Nobody sees their artwork while minting runs — not even the minter. When seal 10,000 lands, all 10,000 reveal in the same moment. Artwork and metadata live fully on-chain, your name as discoverer is recorded forever even if you sell.",
      "10,000 sealed · 1 reveal · fully on-chain",
    ],
  ];
  return (
    <section className="mt-16" aria-label="The mechanism">
      <p className="font-mono text-xs uppercase tracking-widest text-gold">The mechanism</p>
      <h2 className="mt-3 max-w-2xl font-display text-3xl leading-tight text-bone sm:text-4xl">
        A collection that has to be <span className="italic text-mist">mined into existence.</span>
      </h2>
      <p className="mt-3 max-w-2xl text-muted">
        No allowlist, no reveal schedule, no picture to pick. One seal exists at a time, the math
        decides who finds it, and the first confirmed mint keeps it.
      </p>

      <dl className="mt-8 grid grid-cols-2 border border-line lg:grid-cols-6">
        {stats.map(([value, label], i) => (
          <div
            key={label}
            className={`border-line p-4 ${i % 2 === 1 ? "border-l" : ""} ${i >= 2 ? "border-t lg:border-t-0" : ""} ${i > 0 ? "lg:border-l" : ""}`}
          >
            <dt className="sr-only">{label}</dt>
            <dd className="font-display text-2xl text-bone sm:text-3xl">{value}</dd>
            <dd className="mt-1 font-mono text-[11px] uppercase tracking-widest text-muted">
              {label}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {cards.map(([title, body, foot]) => (
          <article key={title} className="border border-line bg-surface p-5">
            <h3 className="font-display text-xl text-bone">{title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
            <p className="mt-4 border-t border-line pt-3 font-mono text-xs text-gold">{foot}</p>
          </article>
        ))}
      </div>

      <figure className="mt-4 border border-line bg-surface p-5">
        <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-display text-xl text-bone">Heat breathes.</span>
          <span className="font-mono text-[11px] uppercase tracking-widest text-muted">
            Seal 1 → 10,000
          </span>
        </figcaption>
        <svg
          viewBox="0 0 720 180"
          className="mt-4 w-full"
          role="img"
          aria-label="Search difficulty moves between 14 and 20 bits across 10,000 seals, rising with every mint and cooling in the quiet"
        >
          {[30, 75, 120, 165].map((y) => (
            <line key={y} x1="40" x2="700" y1={y} y2={y} stroke="#3a342c" strokeWidth="1" />
          ))}
          {[40, 172, 304, 436, 568, 700].map((x) => (
            <line key={x} x1={x} x2={x} y1="30" y2="165" stroke="#3a342c" strokeWidth="1" />
          ))}
          <polyline
            points="40,98 130,72 220,90 310,58 400,82 490,50 580,74 700,44"
            fill="none"
            stroke="#c9efe4"
            strokeWidth="1.5"
          />
          <text x="700" y="20" fill="#c9efe4" fontFamily="monospace" fontSize="11" textAnchor="end">
            HEAT 14–20 BITS
          </text>
          {["CH.1", "CH.2", "CH.3", "CH.4", "CH.5"].map((label, i) => (
            <text
              key={label}
              x={106 + i * 132}
              y="178"
              fill="#a3988c"
              fontFamily="monospace"
              fontSize="10"
              textAnchor="middle"
            >
              {label}
            </text>
          ))}
        </svg>
        <p className="mt-2 text-sm text-muted">
          Search difficulty rises with every mint and cools in the quiet — the harder the hunt,
          the hotter the chain. Five chapters raise the floor as the collection grows.
        </p>
      </figure>
    </section>
  );
}

function YourMints({ address, discoveries, totalMinted }: { address: string; discoveries: Discovery[]; totalMinted: number }) {
  const mine = discoveries.filter(
    (item) => item.finder.toLowerCase() === address.toLowerCase(),
  );
  if (mine.length === 0) return null;
  return (
    <section className="mt-12">
      <h2 className="font-display text-3xl text-bone">Your mints</h2>
      <p className="mt-2 text-sm text-muted">
        Seals this wallet originally minted. Your voting share stays with you even if you sell.
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {mine.map((item) => (
          <li key={item.tokenId} className="border border-line bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-display text-2xl text-bone">#{padId(item.tokenId)}</p>
                <p className="mt-1 font-mono text-xs text-muted">
                  Chapter {generationOf(item.tokenId)} · {formatToll(item.tollCents)}
                </p>
              </div>
              <div className="w-20 shrink-0">
                {isRevealed(totalMinted) ? (
                  <RevealedSeal dna={item.dna} tokenId={item.tokenId} />
                ) : (
                  <OuroMark tokenId={item.tokenId} chapter={generationOf(item.tokenId)} />
                )}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-3">
              <Link
                to="/token/$id"
                params={{ id: String(item.tokenId) }}
                className={buttonClass("ghost")}
              >
                View seal
              </Link>
              {item.txHash ? (
                <a
                  className={buttonClass("ghost")}
                  href={explorerTxUrl(item.txHash)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Transaction ↗
                </a>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

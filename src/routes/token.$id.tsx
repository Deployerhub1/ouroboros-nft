import { useEffect, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { OuroMark, RevealedSeal, isRevealed } from "@/components/mark";
import { Shell } from "@/components/shell";
import { CopyButton, buttonClass } from "@/components/ui";
import { NetworkPill } from "@/components/wallet";
import {
  formatDateTime,
  formatDuration,
  formatEthWei,
  formatInt,
  formatToll,
  padId,
  shortHex,
} from "@/lib/ouroboros/format";
import { ethCall, encodeUint256 } from "@/lib/ouroboros/chain";
import { OWNER_OF_SELECTOR } from "@/lib/ouroboros/chain-artifact";
import { loopIdOf, splitToll } from "@/lib/ouroboros/loop";
import { MAX_SUPPLY, generationOf } from "@/lib/ouroboros/protocol";
import { checkDiscovery, useChamber } from "@/lib/ouroboros/store";
import { CONTRACT_ADDRESS, explorerAddressUrl, explorerTxUrl } from "@/lib/ouroboros/wick";


export const Route = createFileRoute("/token/$id")({
  component: TokenPage,
});

function TokenPage() {
  const { id } = Route.useParams();
  const numeric = Number(id);
  const valid = Number.isInteger(numeric) && numeric >= 1 && numeric <= MAX_SUPPLY;
  return (
    <Shell>
      <div className="mx-auto max-w-6xl px-4 py-8 sm:py-12">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link to="/chain" className="font-mono text-xs uppercase tracking-widest text-muted">
            ← Collection
          </Link>
          <NetworkPill />
        </div>
        {valid ? (
          <SealDetail tokenId={numeric} />
        ) : (
          <p className="mt-8 text-muted">Seals run from 1 to {MAX_SUPPLY.toLocaleString("en-US")}.</p>
        )}
      </div>
    </Shell>
  );
}

function SealDetail({ tokenId }: { tokenId: number }) {
  const discoveries = useChamber((state) => state.discoveries);
  const ready = useChamber((state) => state.ready);
  const totalMinted = useChamber((state) => state.head.minted);
  const discovery = discoveries.find((item) => item.tokenId === tokenId) ?? null;
  const previous =
    tokenId > 1 ? (discoveries.find((item) => item.tokenId === tokenId - 1) ?? null) : null;
  const [owner, setOwner] = useState<string | null | "loading">("loading");

  useEffect(() => {
    let live = true;
    if (!CONTRACT_ADDRESS) {
      setOwner(null);
      return;
    }
    ethCall(CONTRACT_ADDRESS, `${OWNER_OF_SELECTOR}${encodeUint256(BigInt(tokenId))}`)
      .then((raw) => {
        if (!live) return;
        const body = raw.startsWith("0x") ? raw.slice(2) : raw;
        setOwner(`0x${body.slice(-40)}`);
      })
      .catch(() => {
        if (live) setOwner(null);
      });
    return () => {
      live = false;
    };
  }, [tokenId]);

  if (!ready) return <p className="mt-8 text-muted">Loading seal…</p>;
  if (!discovery) {
    return (
      <div className="mt-8 border border-line bg-surface p-5">
        <h1 className="font-display text-3xl text-bone">Seal #{padId(tokenId)}</h1>
        <p className="mt-2 text-muted">
          This seal has no mint record loaded here yet. It may not be minted, or the record is
          still syncing from the chain.
        </p>
        <Link to="/" className={`${buttonClass("primary")} mt-4`}>
          Go to mint
        </Link>
      </div>
    );
  }

  const revealed = isRevealed(totalMinted);
  const split = splitToll(discovery.tollCents, discovery.tollWei);
  const verdict = checkDiscovery(discovery, previous);
  const loopId = loopIdOf(tokenId);

  return (
    <div className="mt-6 grid items-start gap-8 lg:grid-cols-12">
      <div className="lg:col-span-5">
        {revealed ? (
          <RevealedSeal dna={discovery.dna} tokenId={tokenId} />
        ) : (
          <OuroMark tokenId={tokenId} chapter={generationOf(tokenId)} />
        )}
        <p className="mt-3 text-sm text-muted">
          {revealed
            ? "Artwork revealed — the collection has minted out."
            : `Artwork covered until the collection mints out. ${totalMinted.toLocaleString("en-US")} / ${MAX_SUPPLY.toLocaleString("en-US")} seals minted so far.`}
        </p>
      </div>

      <div className="lg:col-span-7">
        <p className="font-mono text-xs uppercase tracking-widest text-muted">
          Chapter {generationOf(tokenId)} of 5 · Loop {loopId}
        </p>
        <h1 className="mt-2 font-display text-5xl text-bone">Seal #{padId(tokenId)}</h1>
        <p className="mt-3 text-muted">
          {verdict.ok
            ? "This seal was found by proof and minted in order."
            : "The contract is the source of truth for this seal."}
        </p>

        <dl className="mt-6 grid grid-cols-2 gap-4">
          <Fact
            label="Current owner"
            value={
              owner === "loading"
                ? "Reading chain…"
                : owner
                  ? shortHex(owner, 6, 4)
                  : "Could not be read"
            }
          />
          <Fact label="Original minter" value={shortHex(discovery.finder, 6, 4)} />
          <Fact label="Mint price paid" value={`${formatToll(discovery.tollCents)} · ${formatEthWei(discovery.tollWei)} ETH`} />
          <Fact label="Voting share created" value={`${formatEthWei(split.loopWei)} ETH (Loop ${loopId})`} />
          <Fact label="Difficulty" value={`${discovery.difficulty} bits`} />
          <Fact label="Minted" value={formatDateTime(discovery.claimedAt)} />
        </dl>
        <p className="mt-3 text-sm text-muted">
          The seal is yours to keep or sell — its discoverer and voting share stay recorded to
          the original minter forever.
        </p>

        <div className="mt-5 flex flex-wrap gap-3">
          {discovery.txHash ? (
            <a
              className={buttonClass("ghost")}
              href={explorerTxUrl(discovery.txHash)}
              target="_blank"
              rel="noreferrer"
            >
              Mint transaction ↗
            </a>
          ) : null}
          <Link to="/loop/$id" params={{ id: String(loopId) }} className={buttonClass("ghost")}>
            Open Loop {loopId}
          </Link>
          {CONTRACT_ADDRESS ? (
            <a
              className={buttonClass("ghost")}
              href={explorerAddressUrl(CONTRACT_ADDRESS)}
              target="_blank"
              rel="noreferrer"
            >
              Contract ↗
            </a>
          ) : null}
        </div>

      </div>
    </div>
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


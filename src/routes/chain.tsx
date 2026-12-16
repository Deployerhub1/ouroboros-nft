import { Link, createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { OuroMark, RevealedSeal, isRevealed } from "@/components/mark";
import { Shell } from "@/components/shell";
import { buttonClass } from "@/components/ui";
import { NetworkPill, useWallet } from "@/components/wallet";
import { cn } from "@/lib/cn";
import { formatToll, padId, shortHex } from "@/lib/ouroboros/format";
import { GENERATION_COUNT, GENERATION_SIZE, MAX_SUPPLY, generationOf } from "@/lib/ouroboros/protocol";
import {
  loadDiscoveriesPage,
  useChamber,
  type DiscoveriesPage,
} from "@/lib/ouroboros/store";

export const Route = createFileRoute("/chain")({
  component: CollectionPage,
});

const PER_PAGE = 60;

function CollectionPage() {
  return (
    <Shell>
      <Collection />
    </Shell>
  );
}

function Collection() {
  const ready = useChamber((state) => state.ready);
  const discoveries = useChamber((state) => state.discoveries);
  const totalDiscoveries = useChamber((state) => state.totalDiscoveries);
  const pinned = useChamber((state) => state.pinned);
  const minted = useChamber((state) => state.head.minted);
  const syncError = useChamber((state) => state.syncError);
  const address = useWallet((state) => state.address);
  const [chapter, setChapter] = useState("all");
  const [bits, setBits] = useState("all");
  const [mineOnly, setMineOnly] = useState(false);
  const [page, setPage] = useState(0);
  // Server page for the pinned contract. The snapshot only holds the most
  // recent 50, so real pagination/filtering happens server-side; the
  // snapshot list below is only a fallback (unpinned, loading, or error).
  const [serverPage, setServerPage] = useState<DiscoveriesPage | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState(false);

  const finder = mineOnly && address ? address.toLowerCase() : undefined;
  const generation = chapter === "all" ? undefined : Number(chapter);
  const difficulty = bits === "all" ? undefined : Number(bits);

  useEffect(() => {
    if (!ready || !pinned) {
      setServerPage(null);
      setPageError(false);
      return;
    }
    let live = true;
    setPageLoading(true);
    loadDiscoveriesPage({
      limit: PER_PAGE,
      offset: page * PER_PAGE,
      generation,
      difficulty,
      finder,
    })
      .then((result) => {
        if (!live) return;
        setServerPage(result);
        setPageError(false);
      })
      .catch(() => {
        if (!live) return;
        setServerPage(null);
        setPageError(true);
      })
      .finally(() => {
        if (live) setPageLoading(false);
      });
    return () => {
      live = false;
    };
    // totalDiscoveries refetches the current page as new seals are indexed.
  }, [ready, pinned, page, generation, difficulty, finder, totalDiscoveries]);

  // If filters/page move past the end (e.g. total shrank), step back.
  useEffect(() => {
    if (serverPage && page > 0 && serverPage.discoveries.length === 0 && serverPage.total > 0) {
      setPage(Math.max(0, Math.ceil(serverPage.total / PER_PAGE) - 1));
    }
  }, [page, serverPage]);

  const bitChoices = useMemo(
    () =>
      serverPage && serverPage.difficulties.length > 0
        ? serverPage.difficulties
        : [...new Set(discoveries.map((item) => item.difficulty))].sort((a, b) => a - b),
    [discoveries, serverPage],
  );

  const filtered = useMemo(
    () =>
      discoveries.filter((item) => {
        if (chapter !== "all" && item.generation !== Number(chapter)) return false;
        if (bits !== "all" && item.difficulty !== Number(bits)) return false;
        if (mineOnly && (!address || item.finder.toLowerCase() !== address.toLowerCase()))
          return false;
        return true;
      }),
    [address, bits, chapter, discoveries, mineOnly],
  );

  const usingServer = pinned && serverPage !== null;
  const matchCount = usingServer ? serverPage.total : filtered.length;
  const pageCount = Math.max(1, Math.ceil(matchCount / PER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const visible = usingServer
    ? serverPage.discoveries
    : filtered.slice(safePage * PER_PAGE, safePage * PER_PAGE + PER_PAGE);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:py-12">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-xs uppercase tracking-widest text-muted">10,000 seals</p>
        <NetworkPill />
      </div>
      <h1 className="mt-3 font-display text-4xl text-bone sm:text-5xl">Collection</h1>
      <p className="mt-3 max-w-2xl text-muted">
        Every seal is found by proof, in order. Artwork stays covered until all 10,000 seals
        have minted — then every seal reveals at once.{" "}
        {syncError && minted === 0 && discoveries.length === 0
          ? "Minted count could not be loaded just now."
          : `${minted.toLocaleString("en-US")} / ${MAX_SUPPLY.toLocaleString("en-US")} minted so far`}
        {!usingServer && discoveries.length < minted
          ? ` · showing the ${discoveries.length.toLocaleString("en-US")} most recent records loaded here`
          : ""}
        .
      </p>

      <div className="mt-6 grid gap-3 sm:grid-cols-4">
        <label className="block">
          <span className="font-mono text-xs uppercase tracking-widest text-muted">Chapter</span>
          <select
            className="mt-1 min-h-12 w-full border border-line bg-surface px-3 text-bone"
            value={chapter}
            onChange={(event) => {
              setChapter(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">All chapters</option>
            {Array.from({ length: GENERATION_COUNT }, (_, index) => (
              <option key={index + 1} value={index + 1}>
                Chapter {index + 1} · seals {(index * GENERATION_SIZE + 1).toLocaleString("en-US")}–
                {((index + 1) * GENERATION_SIZE).toLocaleString("en-US")}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="font-mono text-xs uppercase tracking-widest text-muted">Difficulty</span>
          <select
            className="mt-1 min-h-12 w-full border border-line bg-surface px-3 text-bone"
            value={bits}
            onChange={(event) => {
              setBits(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">Any difficulty</option>
            {bitChoices.map((choice) => (
              <option key={choice} value={choice}>
                {choice} bits
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-12 items-end gap-2 pb-1 text-sm text-bone">
          <input
            type="checkbox"
            className="h-5 w-5 accent-[#1f8a70]"
            checked={mineOnly}
            disabled={!address}
            onChange={(event) => {
              setMineOnly(event.target.checked);
              setPage(0);
            }}
          />
          Originally minted by me
        </label>
        <p className="flex items-end pb-2 font-mono text-xs text-muted" aria-live="polite">
          {syncError && matchCount === 0
            ? "catching up…"
            : `${matchCount.toLocaleString("en-US")} seals match`}
          {pageLoading ? " · loading…" : ""}
        </p>
      </div>

      {!ready ? <p className="mt-8 text-muted">Loading the collection…</p> : null}
      {ready && syncError ? (
        <p className="mt-8 text-gold" aria-live="polite">
          {minted > 0
            ? `Collection is catching up… ${minted.toLocaleString("en-US")} seals have minted so far; the list below fills in as each one is indexed.`
            : "The collection could not be loaded just now — this is not a count of zero. Retrying automatically…"}
        </p>
      ) : null}
      {ready && pageError ? (
        <p className="mt-8 text-muted">
          The full collection could not be loaded, so this shows the most recent seals only.
        </p>
      ) : null}
      {ready && !pageLoading && visible.length === 0 && !syncError && minted === 0 ? (
        <p className="mt-8 text-muted">
          No seals match yet.{" "}
          <Link to="/" className="text-mist underline underline-offset-4">
            Mint the next seal
          </Link>
          .
        </p>
      ) : null}

      <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {visible.map((item) => {
          const revealed = isRevealed(minted);
          return (
            <li key={item.tokenId} className="border border-line bg-surface p-3">
              <Link
                to="/token/$id"
                params={{ id: String(item.tokenId) }}
                aria-label={`View Seal ${item.tokenId}`}
                className="block"
              >
                {revealed ? (
                  <RevealedSeal dna={item.dna} tokenId={item.tokenId} />
                ) : (
                  <OuroMark tokenId={item.tokenId} chapter={generationOf(item.tokenId)} />
                )}
                <p className="mt-3 font-display text-xl text-bone">#{padId(item.tokenId)}</p>
                <p className="mt-1 font-mono text-xs text-muted">
                  Chapter {item.generation} · {item.difficulty} bits · {formatToll(item.tollCents)}
                </p>
                <p className="mt-1 font-mono text-xs text-muted">
                  Original minter {shortHex(item.finder, 4, 4)}
                  {revealed ? " · Revealed" : " · Covered"}
                </p>
              </Link>
            </li>
          );
        })}
      </ul>

      {pageCount > 1 ? (
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={buttonClass("ghost")}
            disabled={safePage === 0 || pageLoading}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Previous
          </button>
          <span className="font-mono text-xs text-muted">
            Page {safePage + 1} of {pageCount} · {PER_PAGE} per page
          </span>
          <button
            type="button"
            className={buttonClass("ghost")}
            disabled={safePage >= pageCount - 1 || pageLoading}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      ) : null}

      <p className="mt-8 text-sm text-muted">
        {MAX_SUPPLY.toLocaleString("en-US")} seals, hard-capped by the contract — every one
        found, none pre-minted.{" "}
        <Link to="/codex" className={cn("text-mist underline underline-offset-4")}>
          How it works
        </Link>
      </p>
    </div>
  );
}

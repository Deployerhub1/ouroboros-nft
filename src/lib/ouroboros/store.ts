import { useEffect } from "react";
import { create } from "zustand";
import {
  getChamber,
  getDiscoveriesPage,
  type ChamberSnapshot,
  type DiscoveriesPage,
} from "./chamber.ts";
import {
  derive,
  isAddress,
  isBytes32,
  leadingZeroBitsHex,
  verifyLink,
  type Hex,
} from "./protocol.ts";
import type { Discovery } from "./types.ts";
import { OPENING_MOTES, TREASURY_ADDRESS, quoteOpen, type CoilHead, type OpenQuote } from "./wick.ts";

export type { Discovery } from "./types.ts";
export type { ChamberSnapshot, DiscoveriesPage } from "./chamber.ts";

export type DiscoveriesPageQuery = {
  limit: number;
  offset: number;
  generation?: number;
  difficulty?: number;
  finder?: string;
};

/**
 * One server-paginated, server-filtered page of discoveries for the pinned
 * contract. The snapshot only carries the most recent 50, so the Collection
 * page must use this to reach the whole supply. Throws on transport/server
 * failure — callers fall back to the snapshot list.
 */
export async function loadDiscoveriesPage(
  query: DiscoveriesPageQuery,
): Promise<DiscoveriesPage> {
  return getDiscoveriesPage({ data: query });
}

type Head = CoilHead & {
  treasury: Hex;
  /** Display-only legacy fields; payment is quoted by the contract. */
  ethUsd: number;
  ethUsdLive: boolean;
  syncedAt: number;
  syncedClientAt: number;
};

type Chamber = {
  /** Most recent discoveries (up to 50) from the snapshot. Page the rest
   *  with getDiscoveriesPage from chamber.ts. */
  discoveries: Discovery[];
  totalDiscoveries: number;
  head: Head;
  contractAddress: Hex | null;
  pinned: boolean;
  chainId: number;
  syncError: string | null;
  ready: boolean;
  clock: number;
  error: string | null;
  apply: (snapshot: ChamberSnapshot) => void;
};

const EMPTY_CHALLENGE = `0x${"00".repeat(32)}` as Hex;

function blankHead(): Head {
  return {
    nextId: 1,
    challenge: EMPTY_CHALLENGE,
    anchorMotes: OPENING_MOTES,
    lastMintMs: 0,
    minted: 0,
    treasury: TREASURY_ADDRESS,
    ethUsd: 0,
    ethUsdLive: false,
    syncedAt: 0,
    syncedClientAt: 0,
  };
}

export const useChamber = create<Chamber>((set) => ({
  discoveries: [],
  totalDiscoveries: 0,
  head: blankHead(),
  contractAddress: null,
  pinned: false,
  chainId: 46630,
  syncError: null,
  ready: false,
  clock: 0,
  error: null,
  apply: (snapshot) => {
    set({
      discoveries: snapshot.discoveries,
      totalDiscoveries: snapshot.totalDiscoveries,
      head: {
        nextId: snapshot.nextId,
        challenge: snapshot.challenge,
        anchorMotes: snapshot.anchorMotes,
        lastMintMs: snapshot.lastMintMs,
        minted: snapshot.minted,
        treasury: snapshot.treasury,
        ethUsd: snapshot.ethUsd,
        ethUsdLive: snapshot.ethUsdLive,
        syncedAt: snapshot.pinned ? snapshot.serverNow : 0,
        syncedClientAt: Date.now(),
      },
      contractAddress: snapshot.contractAddress,
      pinned: snapshot.pinned,
      chainId: snapshot.chainId,
      syncError: snapshot.syncError,
      error: snapshot.syncError,
    });
  },
}));

export function chamberNow(head: Head, clock: number): number {
  void clock;
  if (!head.syncedAt) return Date.now();
  return head.syncedAt + (Date.now() - head.syncedClientAt);
}

export function useOpenQuote(): OpenQuote {
  const head = useChamber((state) => state.head);
  const clock = useChamber((state) => state.clock);
  return quoteOpen(
    {
      nextId: head.nextId,
      challenge: head.challenge,
      anchorMotes: head.anchorMotes,
      lastMintMs: head.lastMintMs,
      minted: head.minted,
    },
    chamberNow(head, clock),
  );
}

export function useHydrateChamber() {
  const ready = useChamber((state) => state.ready);
  useEffect(() => {
    let live = true;
    let pulling = false;
    const pull = async () => {
      if (pulling) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pulling = true;
      try {
        const snapshot = await getChamber();
        if (!live) return;
        useChamber.getState().apply(snapshot);
        useChamber.setState({ ready: true });
      } catch {
        if (!live) return;
        useChamber.setState({
          ready: true,
          error: "The chain could not be read. The search can wait.",
          // Surface on Collection too — a failed load must not look like
          // a truthful 0 minted.
          syncError: "The collection could not be loaded just now. Retrying…",
        });
      } finally {
        pulling = false;
      }
    };
    void pull();
    const poll = setInterval(() => void pull(), 4000);
    const tick = setInterval(() => {
      useChamber.setState((state) => ({ clock: state.clock + 1 }));
    }, 1000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void pull();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(poll);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return ready;
}

export function checkDiscovery(discovery: Discovery, previous: Discovery | null) {
  let nonce: bigint;
  try {
    nonce = BigInt(discovery.nonce);
  } catch {
    return { ok: false as const, reason: "Nonce is not an integer." };
  }
  if (!isBytes32(discovery.dna) || !isAddress(discovery.finder)) {
    return { ok: false as const, reason: "The stored seal is incomplete." };
  }
  if (previous || discovery.tokenId === 1) {
    return verifyLink({
      tokenId: discovery.tokenId,
      generation: discovery.generation,
      difficulty: discovery.difficulty,
      nonce,
      challenge: discovery.challenge,
      embryo: discovery.embryo,
      dna: discovery.dna,
      echo: discovery.echo,
      extraZeros: discovery.extraZeros,
      parent: previous
        ? { dna: previous.dna, nonce: BigInt(previous.nonce), generation: previous.generation }
        : null,
    });
  }
  // Parent not loaded (paginated collection): verify the proof parts against
  // the stored challenge without the parent-link check.
  if (!isBytes32(discovery.challenge) || discovery.challenge === EMPTY_CHALLENGE) {
    return { ok: false as const, reason: "The parent seal is not loaded." };
  }
  const parts = derive(discovery.challenge, discovery.tokenId, discovery.generation, nonce);
  if (
    parts.embryo.toLowerCase() !== discovery.embryo.toLowerCase() ||
    parts.dna.toLowerCase() !== discovery.dna.toLowerCase() ||
    parts.echo.toLowerCase() !== discovery.echo.toLowerCase()
  ) {
    return { ok: false as const, reason: "Proof parts do not recompute from the challenge." };
  }
  const zeros = leadingZeroBitsHex(parts.echo);
  if (zeros < discovery.difficulty) {
    return { ok: false as const, reason: "The echo misses the difficulty bar." };
  }
  return { ok: true as const, extraZeros: zeros - discovery.difficulty };
}

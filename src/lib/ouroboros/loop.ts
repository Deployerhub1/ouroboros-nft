import { MAX_SUPPLY } from "./protocol.ts";

/**
 * Loop constants and pure helpers. Governance itself lives only in the
 * contract — there is no off-chain proposal/vote model anymore.
 */

/** Share of the toll accounted to the loop. Not a second charge. */
export const LOOP_BPS = 4_000;
export const DEV_BPS = 6_000;
export const BPS = 10_000;

export const COHORT = 500;
export const LOOP_COUNT = MAX_SUPPLY / COHORT;

export const LOOP_CATEGORIES = [
  "artist",
  "builder",
  "researcher",
  "experiment",
  "infrastructure",
  "unusual",
] as const;

export type LoopCategory = (typeof LOOP_CATEGORIES)[number];

export function isLoopCategory(value: string): value is LoopCategory {
  return (LOOP_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Display split of a toll. The contract splits only the required wei:
 * loopWei = floor(required * 40%), remainder (incl. dust) to the collection
 * wallet. Prefer the event's loopWei/devWei when available; this helper is
 * for display of amounts that only have a total.
 */
export function splitToll(cents: number, wei: string): {
  loopCents: number;
  devCents: number;
  loopWei: string;
  devWei: string;
} {
  const whole = Math.max(0, Math.floor(cents));
  const loopCents = Math.floor((whole * LOOP_BPS) / BPS);
  const paid = BigInt(wei);
  const loopWei = (paid * BigInt(LOOP_BPS)) / BigInt(BPS);
  return {
    loopCents,
    devCents: whole - loopCents,
    loopWei: loopWei.toString(),
    devWei: (paid - loopWei).toString(),
  };
}

export function loopIdOf(tokenId: number): number {
  if (!Number.isInteger(tokenId) || tokenId < 1 || tokenId > MAX_SUPPLY) {
    throw new Error("That seal is outside the supply.");
  }
  return Math.floor((tokenId - 1) / COHORT) + 1;
}

export function loopBounds(loopId: number): { start: number; end: number } {
  if (!Number.isInteger(loopId) || loopId < 1 || loopId > LOOP_COUNT) {
    throw new Error("That loop does not exist.");
  }
  const start = (loopId - 1) * COHORT + 1;
  return { start, end: Math.min(MAX_SUPPLY, start + COHORT - 1) };
}

export function openLoopId(minted: number): number {
  if (minted >= MAX_SUPPLY) return LOOP_COUNT;
  return loopIdOf(minted + 1);
}

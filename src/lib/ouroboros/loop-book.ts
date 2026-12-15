import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Sql } from "@/lib/db";
import { COHORT, LOOP_BPS, LOOP_CATEGORIES, LOOP_COUNT, loopBounds, openLoopId } from "./loop.ts";
import type { Hex } from "./protocol.ts";

/**
 * The Loop is governed by the contract only. This module used to keep a
 * parallel DB governance model (proposals/votes/pulse writes); that is gone.
 * What remains is a compatible read-only pulse derived from the minted count
 * for snapshot consumers, plus refusing stubs for the old server functions so
 * stale clients get a clear answer instead of recording anything off-chain.
 * Real loop state (balances, phases, proposals, votes) is read from the
 * contract via loop-chain.ts.
 */

export type LoopPulse = {
  id: number;
  start: number;
  end: number;
  found: number;
  status: "accruing" | "selecting" | "timelocked" | "released" | "rolled";
  stage: "accruing" | "propose" | "vote" | "timelock" | "release";
  raisedCents: number;
  raisedWei: string;
  accruedCents: number;
  accruedWei: string;
  discoverers: number;
  nextStart: number | null;
  nextEnd: number | null;
};

export type LoopProposal = {
  id: number;
  proposer: Hex;
  recipient: Hex;
  category: string;
  statement: string;
  url: string;
  weight: number;
  voters: number;
};

export type LoopBoard = {
  pulse: LoopPulse;
  proposals: LoopProposal[];
  history: LoopPulse[];
  loopBps: number;
  cohort: number;
};

/** Pulse derived from minted count only. No DB reads or writes. */
export function loopPulse(minted: number): LoopPulse {
  const id = openLoopId(Math.max(0, minted));
  const bounds = loopBounds(id);
  const found = minted >= bounds.start ? Math.max(0, Math.min(COHORT, minted - bounds.start + 1)) : 0;
  const next = id < LOOP_COUNT ? loopBounds(id + 1) : null;
  return {
    id,
    start: bounds.start,
    end: bounds.end,
    found,
    status: "accruing",
    stage: "accruing",
    raisedCents: 0,
    raisedWei: "0",
    accruedCents: 0,
    accruedWei: "0",
    discoverers: 0,
    nextStart: next?.start ?? null,
    nextEnd: next?.end ?? null,
  };
}

/** Back-compat: previously synced DB loop rows. Now a pure derivation. */
export async function syncLoops(_sql: Sql, _minted: number, _now: number): Promise<void> {
  // No-op. The contract is the only loop ledger.
}

export async function readLoopPulse(_sql: Sql, minted: number, _now: number): Promise<LoopPulse> {
  return loopPulse(minted);
}

function emptyBoard(loopId: number | null): LoopBoard & { detailId: number } {
  const pulse = loopPulse(0);
  const detailId = loopId ?? pulse.id;
  const bounds = loopBounds(detailId);
  return {
    detailId,
    pulse: { ...pulse, id: detailId, start: bounds.start, end: bounds.end, found: 0 },
    proposals: [],
    history: [],
    loopBps: LOOP_BPS,
    cohort: COHORT,
  };
}

export const getLoopBoard = createServerFn({ method: "GET" }).handler(
  async (): Promise<LoopBoard & { detailId: number }> => emptyBoard(null),
);

export const getLoopPage = createServerFn({ method: "POST" })
  .validator(z.object({ loopId: z.number().int().min(1).max(LOOP_COUNT) }))
  .handler(async ({ data }): Promise<LoopBoard & { detailId: number }> => emptyBoard(data.loopId));

const refused = { ok: false as const, reason: "The contract decides this. This site cannot record a winner." };

export const submitProposal = createServerFn({ method: "POST" })
  .validator(z.object({
    loopId: z.number().int().min(1).max(LOOP_COUNT),
    recipient: z.string(),
    category: z.string(),
    statement: z.string(),
    url: z.string().default(""),
    signature: z.string(),
  }))
  .handler(async () => refused);

export const castVote = createServerFn({ method: "POST" })
  .validator(z.object({
    loopId: z.number().int().min(1).max(LOOP_COUNT),
    proposalId: z.number().int().positive(),
    signature: z.string(),
  }))
  .handler(async () => refused);

export const castCancel = createServerFn({ method: "POST" })
  .validator(z.object({
    loopId: z.number().int().min(1).max(LOOP_COUNT),
    signature: z.string(),
  }))
  .handler(async () => refused);

export const releaseLoop = createServerFn({ method: "POST" })
  .validator(z.object({ loopId: z.number().int().min(1).max(LOOP_COUNT) }))
  .handler(async () => refused);

export { LOOP_CATEGORIES };

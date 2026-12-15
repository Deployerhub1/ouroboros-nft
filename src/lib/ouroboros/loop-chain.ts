import {
  ACCEPT_SELECTOR,
  ADVANCE_SELECTOR,
  HAS_PROPOSED_SELECTOR,
  HEAD_SELECTOR,
  LOOP_OF_SELECTOR,
  PROPOSAL_OF_SELECTOR,
  PROPOSE_SELECTOR,
  RELEASE_SELECTOR,
  ROUND_VOTES_SELECTOR,
  STRANDED_SELECTOR,
  VOTE_SELECTOR,
  VOTER_CAST_SELECTOR,
  WEIGHT_OF_SELECTOR,
} from "./chain-artifact.ts";
import {
  encodeAddressWord,
  encodeUint256,
  ethCall,
  readClaimable,
  rpcCall,
  withdrawClaimCalldata,
  wordsOf,
} from "./chain.ts";
import type { Hex } from "./protocol.ts";
import { LOOP_COUNT, loopBounds } from "./loop.ts";
import { CONTRACT_ADDRESS } from "./wick.ts";

export { readClaimable, withdrawClaimCalldata };

export const PHASES = [
  "Collecting",
  "Proposals",
  "Voting",
  "Waiting to pay",
  "Released",
  "Rolled forward",
] as const;

export const CHAIN_CATEGORIES = [
  "Artist",
  "Open-source builder",
  "Researcher",
  "On-chain experiment",
  "Public infrastructure",
  "Unusual experiment",
] as const;

export const DISCLAIMER =
  "Ouroboros does not guarantee or endorse proposals. Review proposals independently before voting.";

export type LoopView = {
  id: number;
  balance: bigint;
  eligible: bigint;
  payout: bigint;
  participating: bigint;
  deadline: bigint;
  proposalCount: number;
  voterCount: number;
  winnerId: number;
  round: number;
  phase: number;
  winner: string;
  releasedAt: bigint;
  releaseBlock: bigint;
  snap: boolean;
  /** 1 when the winner's money sits in claimable, not yet actually paid. */
  claimablePending: boolean;
};

export type ProposalView = {
  id: number;
  proposer: string;
  recipient: string;
  votes: bigint;
  category: number;
  accepted: boolean;
  title: string;
  description: string;
  url: string;
};

export type LoopBoard =
  | { kind: "missing" | "unknown" | "rpc" }
  | { kind: "live"; minted: number; stranded: bigint; loops: LoopView[]; blockNumber: number };

export function encodeWords(selector: string, words: bigint[]): Hex {
  const body = words.map((word) => encodeUint256(word)).join("");
  return `${selector}${body}` as Hex;
}

function encodeBytes(bytes: Uint8Array): string {
  const length = bytes.length.toString(16).padStart(64, "0");
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  const width = Math.ceil(bytes.length / 32) * 64;
  return length + hex.padEnd(width, "0");
}

export function encodePropose(args: {
  loopId: number;
  recipient: string;
  category: number;
  title: string;
  description: string;
  url: string;
}): Hex {
  const title = new TextEncoder().encode(args.title);
  const description = new TextEncoder().encode(args.description);
  const url = new TextEncoder().encode(args.url);
  const titleOffset = 6 * 32;
  const descOffset = titleOffset + 32 + Math.ceil(title.length / 32) * 32;
  const urlOffset = descOffset + 32 + Math.ceil(description.length / 32) * 32;
  const head = [
    BigInt(args.loopId),
    BigInt(args.recipient),
    BigInt(args.category),
    BigInt(titleOffset),
    BigInt(descOffset),
    BigInt(urlOffset),
  ]
    .map((word) => encodeUint256(word))
    .join("");
  return `${PROPOSE_SELECTOR}${head}${encodeBytes(title)}${encodeBytes(description)}${encodeBytes(url)}` as Hex;
}

export function encodeAccept(loopId: number, proposalId: number): Hex {
  return encodeWords(ACCEPT_SELECTOR, [BigInt(loopId), BigInt(proposalId)]);
}

export function encodeVote(loopId: number, proposalId: number): Hex {
  return encodeWords(VOTE_SELECTOR, [BigInt(loopId), BigInt(proposalId)]);
}

export function encodeAdvance(loopId: number): Hex {
  return encodeWords(ADVANCE_SELECTOR, [BigInt(loopId)]);
}

export function encodeRelease(loopId: number): Hex {
  return encodeWords(RELEASE_SELECTOR, [BigInt(loopId)]);
}

function bodyOf(hex: string): string {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  return body.toLowerCase();
}

function wordAt(body: string, index: number): bigint {
  const slice = body.slice(index * 64, index * 64 + 64);
  if (slice.length !== 64) throw new Error("Short word.");
  return BigInt(`0x${slice}`);
}

function addressOf(word: bigint): string {
  return `0x${word.toString(16).padStart(40, "0").slice(-40)}`;
}

function readString(body: string, offset: number): string {
  const start = offset * 2;
  const length = Number(wordAt(body, Math.floor(start / 64)));
  if (!Number.isFinite(length) || length < 0 || start + 64 + length * 2 > body.length) {
    throw new Error("Bad string.");
  }
  const hex = body.slice(start + 64, start + 64 + length * 2);
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

/** loopOf: previous 14 fields + claimablePending appended (FIXED-DESIGN). */
export function decodeLoop(hex: string, id: number): LoopView {
  const body = bodyOf(hex);
  if (body.length < 64 * 14) throw new Error("Short loop.");
  return {
    id,
    balance: wordAt(body, 0),
    eligible: wordAt(body, 1),
    payout: wordAt(body, 2),
    participating: wordAt(body, 3),
    deadline: wordAt(body, 4),
    proposalCount: Number(wordAt(body, 5)),
    voterCount: Number(wordAt(body, 6)),
    winnerId: Number(wordAt(body, 7)),
    round: Number(wordAt(body, 8)),
    phase: Number(wordAt(body, 9)),
    winner: addressOf(wordAt(body, 10)),
    releasedAt: wordAt(body, 11),
    releaseBlock: wordAt(body, 12),
    snap: wordAt(body, 13) === 1n,
    claimablePending: body.length >= 64 * 15 ? wordAt(body, 14) === 1n : false,
  };
}

export function decodeProposal(hex: string, id: number): ProposalView {
  const body = bodyOf(hex);
  if (body.length < 64 * 8) throw new Error("Short proposal.");
  return {
    id,
    proposer: addressOf(wordAt(body, 0)),
    recipient: addressOf(wordAt(body, 1)),
    votes: wordAt(body, 2),
    category: Number(wordAt(body, 3)),
    accepted: wordAt(body, 4) === 1n,
    title: readString(body, Number(wordAt(body, 5))),
    description: readString(body, Number(wordAt(body, 6))),
    url: readString(body, Number(wordAt(body, 7))),
  };
}

export function discoveredInLoop(loopId: number, minted: number): number {
  const { start, end } = loopBounds(loopId);
  if (minted < start) return 0;
  return Math.min(end, minted) - start + 1;
}

export function focusLoopId(loops: LoopView[], minted: number): number {
  const hot = loops.find((loop) => loop.phase === 1 || loop.phase === 2 || loop.phase === 3);
  if (hot) return hot.id;
  if (minted >= 10_000) return LOOP_COUNT;
  return Math.floor(minted / 500) + 1;
}

export function quorumMet(loop: LoopView): boolean {
  return loop.participating > loop.eligible / 2n && loop.voterCount >= 3;
}

/** Paid means released AND the money actually moved (not sitting in claimable). */
export function isPaid(loop: LoopView): boolean {
  return loop.phase === 4 && !loop.claimablePending;
}

export function weightShare(part: bigint, whole: bigint): string {
  if (whole <= 0n) return "0%";
  const bps = (part * 10_000n) / whole;
  const wholePct = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, "0");
  return `${wholePct.toString()}.${frac}%`;
}

export function formatRemaining(deadline: bigint, nowSec: number): string {
  const left = Number(deadline) - nowSec;
  if (!Number.isFinite(left) || left <= 0) return "Ready";
  const days = Math.floor(left / 86_400);
  const hours = Math.floor((left % 86_400) / 3_600);
  const mins = Math.floor((left % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${Math.max(1, mins)}m left`;
}

/**
 * Read the whole board at one pinned block so phase/balance/quorum
 * shown together actually coexisted. Contract comes from env pin.
 */
export async function loadBoard(
  contract: string | null = CONTRACT_ADDRESS,
): Promise<LoopBoard> {
  if (!contract) return { kind: "missing" };
  let blockHex: string;
  try {
    const code = await rpcCall<string>("eth_getCode", [contract, "latest"]);
    if (!code || code === "0x" || code === "0x0") return { kind: "missing" };
    blockHex = await rpcCall<string>("eth_blockNumber", []);
  } catch {
    return { kind: "rpc" };
  }
  try {
    const [head, stranded, ...loops] = await Promise.all([
      ethCall(contract, HEAD_SELECTOR, blockHex),
      ethCall(contract, STRANDED_SELECTOR, blockHex),
      ...Array.from({ length: LOOP_COUNT }, (_, index) =>
        ethCall(
          contract,
          encodeWords(LOOP_OF_SELECTOR, [BigInt(index + 1)]),
          blockHex,
        ),
      ),
    ]);
    const minted = Number(wordsOf(head)[4]);
    if (!Number.isFinite(minted)) return { kind: "rpc" };
    return {
      kind: "live",
      minted,
      stranded: wordsOf(stranded)[0] ?? 0n,
      loops: loops.map((hex, index) => decodeLoop(hex, index + 1)),
      blockNumber: Number(BigInt(blockHex)),
    };
  } catch {
    return { kind: "rpc" };
  }
}

export const PROPOSALS_PER_PAGE = 50;

export type ProposalPage = {
  proposals: ProposalView[];
  total: number;
  offset: number;
  limit: number;
};

/** All proposals, paginated 50/page. Nothing is silently hidden. */
export async function loadProposals(
  contract: string,
  loopId: number,
  count: number,
  offset = 0,
  limit = PROPOSALS_PER_PAGE,
): Promise<ProposalPage | null> {
  const total = Math.max(0, count);
  const start = Math.min(Math.max(0, offset), total);
  const end = Math.min(total, start + limit);
  if (end <= start) return { proposals: [], total, offset: start, limit };
  try {
    const rows = await Promise.all(
      Array.from({ length: end - start }, (_, index) =>
        ethCall(
          contract,
          encodeWords(PROPOSAL_OF_SELECTOR, [BigInt(loopId), BigInt(start + index + 1)]),
        ),
      ),
    );
    return {
      proposals: rows.map((hex, index) => decodeProposal(hex, start + index + 1)),
      total,
      offset: start,
      limit,
    };
  } catch {
    return null;
  }
}

export async function loadVoter(
  contract: string,
  loopId: number,
  who: string,
): Promise<{ weight: bigint; voted: boolean; proposed: boolean } | null> {
  try {
    const whoWord = encodeAddressWord(who);
    const [weight, voted, proposed] = await Promise.all([
      ethCall(contract, `${WEIGHT_OF_SELECTOR}${encodeUint256(BigInt(loopId))}${whoWord}`),
      ethCall(contract, `${VOTER_CAST_SELECTOR}${encodeUint256(BigInt(loopId))}${whoWord}`),
      ethCall(contract, `${HAS_PROPOSED_SELECTOR}${encodeUint256(BigInt(loopId))}${whoWord}`),
    ]);
    return {
      weight: wordsOf(weight)[0] ?? 0n,
      voted: wordsOf(voted)[0] === 1n,
      proposed: wordsOf(proposed)[0] === 1n,
    };
  } catch {
    return null;
  }
}

export function roundVotesCall(loopId: number, round: number, proposalId: number): Hex {
  return encodeWords(ROUND_VOTES_SELECTOR, [BigInt(loopId), BigInt(round), BigInt(proposalId)]);
}

import { keccak_256 } from "@noble/hashes/sha3.js";

/**
 * Ouroboros v1 — self-proving NFT predicate.
 *
 * Ethereum keccak256 (not NIST SHA3). Same bytes as Solidity abi.encodePacked.
 *
 * Challenge C(1) = H(0x01 ‖ uint256(chainId) ‖ contract ‖ GENESIS_SEED ‖ uint256(1))
 *   (domain-separated per chain/deployment; solver reads it from head())
 * Challenge C(n) = H(0x01 ‖ dnaₙ₋₁ ‖ nonceₙ₋₁ ‖ uint16(n−1) ‖ generationₙ₋₁)
 *
 * Embryo E = H(0x02 ‖ C ‖ uint256(id) ‖ uint16(generation) ‖ uint64(nonce))
 * DNA    D = H(0x03 ‖ E ‖ C ‖ uint256(id))
 * Echo   G = H(0x04 ‖ D ‖ E ‖ C)
 *
 * Valid iff the echo has at least `difficulty` leading zero bits,
 * i.e. uint256(G) < 2^(256 − difficulty).
 *
 * The bit-bar is not a table. The wick in wick.ts sets it: heat rises on a
 * claim and cools while the chain is quiet. DNA is not a free parameter. The
 * nonce induces the embryo, the embryo is folded into the DNA, and the echo
 * hashes that DNA against itself. The next challenge is a mutation of the
 * accepted DNA. Any nonce that clears the bar is valid. This solver may start
 * at any origin; the scan upward is deterministic.
 */

export const MAX_SUPPLY = 10_000;
export const PROTOCOL_VERSION = "ouroboros/v1";

export const DOMAIN = {
  challenge: 0x01,
  embryo: 0x02,
  dna: 0x03,
  echo: 0x04,
  commit: 0x05,
} as const;

/** Local stand-in for msg.sender when no wallet is connected. Not a key. */
export const CHAMBER_FINDER = `0x${"11".repeat(20)}` as Hex;

export const GENERATION_SIZE = 2000;
export const GENERATION_NAMES = [
  "",
  "Primordial",
  "Verdigris",
  "Coil",
  "Gilt",
  "Ouro",
] as const;
export const GENERATION_COUNT = GENERATION_NAMES.length - 1;

const GENESIS_LABEL = "OUROBOROS/v1/genesis";
const GENESIS_SEED = keccak_256(new TextEncoder().encode(GENESIS_LABEL));

export type Hex = `0x${string}`;

export type ProofParts = {
  embryo: Hex;
  dna: Hex;
  echo: Hex;
};

export type FoundProof = ProofParts & {
  nonce: number;
  attempts: number;
  extraZeros: number;
};

export type VerifyResult = { ok: true; extraZeros: number } | { ok: false; reason: string };

export function bytesToHex(bytes: Uint8Array): Hex {
  let out = "0x";
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out as Hex;
}

export function hexToBytes(hex: string): Uint8Array {
  const raw = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (raw.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(raw)) throw new Error("Malformed hex");
  const out = new Uint8Array(raw.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(raw.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const GENESIS_SEED_HEX: Hex = bytesToHex(GENESIS_SEED);
export const GENESIS_LABEL_TEXT = GENESIS_LABEL;

export function isBytes32(hex: string): hex is Hex {
  return /^0x[0-9a-fA-F]{64}$/.test(hex);
}

export function isAddress(hex: string): hex is Hex {
  return /^0x[0-9a-fA-F]{40}$/.test(hex);
}

export function normalizeAddress(addr: string): Hex {
  const hex = addr.toLowerCase();
  if (!isAddress(hex)) throw new Error("Not an address");
  return hex;
}

function writeU16(buf: Uint8Array, offset: number, n: number) {
  buf[offset] = (n >>> 8) & 0xff;
  buf[offset + 1] = n & 0xff;
}

function writeU64(buf: Uint8Array, offset: number, nonce: number) {
  let x = nonce;
  for (let i = 7; i >= 0; i--) {
    buf[offset + i] = x % 256;
    x = Math.floor(x / 256);
  }
}

function writeU64Big(buf: Uint8Array, offset: number, nonce: bigint) {
  let x = nonce;
  for (let i = 7; i >= 0; i--) {
    buf[offset + i] = Number(x & 0xffn);
    x >>= 8n;
  }
}

function writeU256(buf: Uint8Array, offset: number, n: bigint) {
  let x = n;
  for (let i = 31; i >= 0; i--) {
    buf[offset + i] = Number(x & 0xffn);
    x >>= 8n;
  }
}

export function generationOf(tokenId: number): number {
  assertTokenId(tokenId);
  return Math.floor((tokenId - 1) / GENERATION_SIZE) + 1;
}

export function expectedAttempts(bits: number): number {
  return 2 ** bits;
}

function assertTokenId(tokenId: number) {
  if (!Number.isInteger(tokenId) || tokenId < 1 || tokenId > MAX_SUPPLY) {
    throw new Error("Token id is outside 1..10000");
  }
}

export function challengeFor(args: {
  tokenId: number;
  parentDna?: Hex;
  parentNonce?: bigint;
  parentGeneration?: number;
  /** Genesis domain separation; required to match a real deployment. */
  chainId?: number;
  contractAddress?: Hex;
}): Hex {
  if (args.tokenId === 1) {
    const pre = new Uint8Array(117);
    pre[0] = DOMAIN.challenge;
    writeU256(pre, 1, BigInt(args.chainId ?? 0));
    if (args.contractAddress) {
      if (!isAddress(args.contractAddress)) throw new Error("Contract address is not 20 bytes");
      pre.set(hexToBytes(args.contractAddress), 33);
    }
    pre.set(GENESIS_SEED, 53);
    writeU256(pre, 85, 1n);
    return bytesToHex(keccak_256(pre));
  }
  assertTokenId(args.tokenId);
  if (
    args.parentDna === undefined ||
    args.parentNonce === undefined ||
    args.parentGeneration === undefined
  ) {
    throw new Error("Parent state is required");
  }
  if (!isBytes32(args.parentDna)) throw new Error("Parent DNA is not 32 bytes");
  const pre = new Uint8Array(45);
  pre[0] = DOMAIN.challenge;
  pre.set(hexToBytes(args.parentDna), 1);
  writeU64Big(pre, 33, args.parentNonce);
  writeU16(pre, 41, args.tokenId - 1);
  writeU16(pre, 43, args.parentGeneration);
  return bytesToHex(keccak_256(pre));
}

const NONCE_AT = 67;

export type SearchBuffers = {
  embryoPre: Uint8Array;
  dnaPre: Uint8Array;
  echoPre: Uint8Array;
};

export function createSearchBuffers(
  challenge: Uint8Array,
  tokenId: number,
  generation: number,
): SearchBuffers {
  if (challenge.length !== 32) throw new Error("Challenge must be 32 bytes");
  const embryoPre = new Uint8Array(75);
  embryoPre[0] = DOMAIN.embryo;
  embryoPre.set(challenge, 1);
  writeU256(embryoPre, 33, BigInt(tokenId));
  writeU16(embryoPre, 65, generation);
  const dnaPre = new Uint8Array(97);
  dnaPre[0] = DOMAIN.dna;
  dnaPre.set(challenge, 33);
  writeU256(dnaPre, 65, BigInt(tokenId));
  const echoPre = new Uint8Array(97);
  echoPre[0] = DOMAIN.echo;
  echoPre.set(challenge, 65);
  return { embryoPre, dnaPre, echoPre };
}

export function writeNonce(embryoPre: Uint8Array, nonce: number) {
  writeU64(embryoPre, NONCE_AT, nonce);
}

/** Hash one nonce. Mutates the DNA and echo preimage buffers. */
export function hashCandidate(bufs: SearchBuffers): {
  embryo: Uint8Array;
  dna: Uint8Array;
  echo: Uint8Array;
} {
  const embryo = keccak_256(bufs.embryoPre);
  bufs.dnaPre.set(embryo, 1);
  const dna = keccak_256(bufs.dnaPre);
  bufs.echoPre.set(dna, 1);
  bufs.echoPre.set(embryo, 33);
  const echo = keccak_256(bufs.echoPre);
  return { embryo, dna, echo };
}

export function leadingZeroBits(bytes: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i]!;
    if (v === 0) {
      n += 8;
      continue;
    }
    return n + (Math.clz32(v) - 24);
  }
  return n;
}

export function leadingZeroBitsHex(hex: Hex): number {
  return leadingZeroBits(hexToBytes(hex));
}

export function derive(
  challenge: Hex,
  tokenId: number,
  generation: number,
  nonce: bigint,
): ProofParts {
  if (nonce < 0n || nonce > 0xffffffffffffffffn) throw new Error("Nonce is not a uint64");
  const bufs = createSearchBuffers(hexToBytes(challenge), tokenId, generation);
  writeU64Big(bufs.embryoPre, NONCE_AT, nonce);
  const hashed = hashCandidate(bufs);
  return {
    embryo: bytesToHex(hashed.embryo),
    dna: bytesToHex(hashed.dna),
    echo: bytesToHex(hashed.echo),
  };
}

export function meetsDifficulty(echo: Hex, bits: number): boolean {
  return leadingZeroBitsHex(echo) >= bits;
}

export function commitmentOf(args: {
  dna: Hex;
  nonce: bigint;
  secret: Hex;
  finder: Hex;
  tokenId: number;
  challenge: Hex;
}): Hex {
  if (!isBytes32(args.dna) || !isBytes32(args.secret) || !isBytes32(args.challenge)) {
    throw new Error("Commitment field is not 32 bytes");
  }
  if (!isAddress(args.finder)) throw new Error("Finder is not an address");
  const pre = new Uint8Array(157);
  pre[0] = DOMAIN.commit;
  pre.set(hexToBytes(args.dna), 1);
  writeU64Big(pre, 33, args.nonce);
  pre.set(hexToBytes(args.secret), 41);
  pre.set(hexToBytes(args.finder), 73);
  writeU256(pre, 93, BigInt(args.tokenId));
  pre.set(hexToBytes(args.challenge), 125);
  return bytesToHex(keccak_256(pre));
}

export function randomSecret(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** Uniform origin in 0 .. 2^32−2^20 so a scan still fits in a safe integer. */
export function randomOrigin(): number {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const n = bytes[0]! * 16_777_216 + bytes[1]! * 65_536 + bytes[2]! * 256 + bytes[3]!;
  return n % (2 ** 32 - 2 ** 20);
}

export function verifyLink(args: {
  tokenId: number;
  generation: number;
  difficulty: number;
  nonce: bigint;
  challenge: Hex;
  embryo: Hex;
  dna: Hex;
  echo: Hex;
  extraZeros: number;
  parent: { dna: Hex; nonce: bigint; generation: number } | null;
  chainId?: number;
  contractAddress?: Hex;
}): VerifyResult {
  if (!Number.isInteger(args.tokenId) || args.tokenId < 1 || args.tokenId > MAX_SUPPLY) {
    return { ok: false, reason: "Token id is outside 1..10000." };
  }
  if (args.tokenId === 1 && args.parent !== null) {
    return { ok: false, reason: "Token 1 has no parent." };
  }
  if (args.tokenId > 1 && args.parent === null) {
    return { ok: false, reason: "This token is missing its parent." };
  }
  let expectedChallenge: Hex;
  try {
    expectedChallenge =
      args.tokenId === 1
        ? challengeFor({ tokenId: 1, chainId: args.chainId, contractAddress: args.contractAddress })
        : challengeFor({
            tokenId: args.tokenId,
            parentDna: args.parent!.dna,
            parentNonce: args.parent!.nonce,
            parentGeneration: args.parent!.generation,
          });
  } catch {
    return { ok: false, reason: "Parent state could not be read." };
  }
  if (expectedChallenge.toLowerCase() !== args.challenge.toLowerCase()) {
    return { ok: false, reason: "The challenge does not match the parent." };
  }
  if (args.generation !== generationOf(args.tokenId)) {
    return { ok: false, reason: "Generation does not match the token id." };
  }
  if (!Number.isInteger(args.difficulty) || args.difficulty < 1 || args.difficulty > 64) {
    return { ok: false, reason: "The wick bar is not a usable width." };
  }
  let parts: ProofParts;
  try {
    parts = derive(args.challenge, args.tokenId, args.generation, args.nonce);
  } catch {
    return { ok: false, reason: "The nonce could not be derived." };
  }
  if (parts.embryo.toLowerCase() !== args.embryo.toLowerCase()) {
    return { ok: false, reason: "Embryo does not match the nonce." };
  }
  if (parts.dna.toLowerCase() !== args.dna.toLowerCase()) {
    return { ok: false, reason: "DNA does not match the embryo." };
  }
  if (parts.echo.toLowerCase() !== args.echo.toLowerCase()) {
    return { ok: false, reason: "Echo does not match the DNA." };
  }
  const zeros = leadingZeroBitsHex(parts.echo);
  if (zeros < args.difficulty) {
    return { ok: false, reason: "The echo misses the difficulty bar." };
  }
  if (args.extraZeros !== zeros - args.difficulty) {
    return { ok: false, reason: "Surplus zero bits were miscounted." };
  }
  return { ok: true, extraZeros: args.extraZeros };
}

export function searchSync(opts: {
  challenge: Hex;
  tokenId: number;
  generation: number;
  difficulty: number;
  maxAttempts: number;
  startNonce?: number;
}): FoundProof | null {
  const bufs = createSearchBuffers(hexToBytes(opts.challenge), opts.tokenId, opts.generation);
  const start = opts.startNonce ?? 0;
  const last = start + opts.maxAttempts;
  for (let nonce = start; nonce < last; nonce++) {
    writeNonce(bufs.embryoPre, nonce);
    const hashed = hashCandidate(bufs);
    const zeros = leadingZeroBits(hashed.echo);
    if (zeros >= opts.difficulty) {
      return {
        nonce,
        attempts: nonce - start + 1,
        extraZeros: zeros - opts.difficulty,
        embryo: bytesToHex(hashed.embryo),
        dna: bytesToHex(hashed.dna),
        echo: bytesToHex(hashed.echo),
      };
    }
  }
  return null;
}

/**
 * Search nonces origin, origin+stride, origin+2*stride, ... for up to
 * maxAttempts tries. Workers each take one residue class modulo the worker
 * count, so parallel search never duplicates work. Returns the hit (with
 * attempts = tries by THIS searcher) plus best-bits telemetry.
 */
export function searchRange(opts: {
  challenge: Hex;
  tokenId: number;
  generation: number;
  difficulty: number;
  origin: number;
  stride: number;
  maxAttempts: number;
}): { hit: FoundProof | null; bestBits: number; bestEcho: Hex; tried: number } {
  const bufs = createSearchBuffers(hexToBytes(opts.challenge), opts.tokenId, opts.generation);
  let bestBits = 0;
  let bestEcho = bytesToHex(new Uint8Array(32));
  for (let i = 0; i < opts.maxAttempts; i++) {
    const nonce = opts.origin + i * opts.stride;
    writeNonce(bufs.embryoPre, nonce);
    const hashed = hashCandidate(bufs);
    const zeros = leadingZeroBits(hashed.echo);
    if (zeros > bestBits) {
      bestBits = zeros;
      bestEcho = bytesToHex(hashed.echo);
    }
    if (zeros >= opts.difficulty) {
      return {
        hit: {
          nonce,
          attempts: i + 1,
          extraZeros: zeros - opts.difficulty,
          embryo: bytesToHex(hashed.embryo),
          dna: bytesToHex(hashed.dna),
          echo: bytesToHex(hashed.echo),
        },
        bestBits,
        bestEcho,
        tried: i + 1,
      };
    }
  }
  return { hit: null, bestBits, bestEcho, tried: opts.maxAttempts };
}

export type SearchProgress = {
  attempts: number;
  elapsedMs: number;
  rate: number;
  bestBits: number;
  bestEcho: Hex;
  origin: number;
};

export type SearchHit = FoundProof & { elapsedMs: number; origin: number };

export async function runSearch(opts: {
  challenge: Hex;
  tokenId: number;
  generation: number;
  difficulty: number | (() => number);
  origin?: number;
  signal: { stopped: boolean };
  onProgress: (progress: SearchProgress) => void;
}): Promise<SearchHit | "stopped"> {
  const origin = opts.origin ?? 0;
  const bufs = createSearchBuffers(hexToBytes(opts.challenge), opts.tokenId, opts.generation);
  const started = performance.now();
  let nonce = origin;
  let bestBits = 0;
  let bestEcho = bytesToHex(new Uint8Array(32));
  await yieldToUi();
  // Time-sliced fallback (workers are the primary path): hash in ~8ms
  // slices so the UI stays responsive without a frame-rate ceiling.
  const sliceMs = 8;
  const bar = () => {
    const bits = typeof opts.difficulty === "function" ? opts.difficulty() : opts.difficulty;
    if (!Number.isInteger(bits) || bits < 1 || bits > 64) throw new Error("The wick bar is not a usable width.");
    return bits;
  };
  for (;;) {
    if (opts.signal.stopped) return "stopped";
    if (nonce > 2 ** 32 + 2 ** 24) throw new Error("Nonce scan left the safe range");
    const sliceEnd = performance.now() + sliceMs;
    for (; performance.now() < sliceEnd; nonce++) {
      writeNonce(bufs.embryoPre, nonce);
      const hashed = hashCandidate(bufs);
      const zeros = leadingZeroBits(hashed.echo);
      const need = bar();
      if (zeros > bestBits) {
        bestBits = zeros;
        bestEcho = bytesToHex(hashed.echo);
      }
      if (zeros >= need) {
        const elapsedMs = performance.now() - started;
        const hit: SearchHit = {
          nonce,
          attempts: nonce - origin + 1,
          extraZeros: zeros - need,
          embryo: bytesToHex(hashed.embryo),
          dna: bytesToHex(hashed.dna),
          echo: bytesToHex(hashed.echo),
          elapsedMs,
          origin,
        };
        return hit;
      }
    }
    const elapsedMs = performance.now() - started;
    const attempts = nonce - origin;
    opts.onProgress({
      attempts,
      elapsedMs,
      rate: elapsedMs > 0 ? (attempts * 1000) / elapsedMs : 0,
      bestBits,
      bestEcho,
      origin,
    });
    await yieldToUi();
  }
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

/** Reference leading-zero count. Mirrors the Solidity binary count, including 256 for zero. */
export function leadingZerosBinary(hex: Hex): number {
  const bytes = hexToBytes(hex);
  let x = 0n;
  for (const b of bytes) x = (x << 8n) | BigInt(b);
  if (x === 0n) return 256;
  let n = 0;
  const sh = (k: number) => {
    const limit = 1n << BigInt(256 - k);
    if (x < limit) {
      n += k;
      x = (x << BigInt(k)) & ((1n << 256n) - 1n);
    }
  };
  sh(128);
  sh(64);
  sh(32);
  sh(16);
  sh(8);
  sh(4);
  sh(2);
  sh(1);
  return n;
}

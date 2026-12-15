import { GENERATION_COUNT, GENERATION_NAMES, MAX_SUPPLY, generationOf, type Hex } from "./protocol.ts";

/**
 * The wick — Ouroboros heat.
 *
 * 8 motes = 1 bit. This is not a fixed schedule and not a quarter-bit ladder.
 * It opens at 16 bits so a search is something you can watch.
 * A claim adds 5 motes. Silence removes 1 mote every 8 seconds.
 * After two quiet minutes the chapter hearth sinks too, at most 10 motes,
 * and never under the 14-bit bedrock.
 * A proof with extra zero bits dampens the next rise, but the rise stays at least 1 mote.
 * The bar you must clear is ceil(live motes / 8). A stronger proof is accepted.
 */

export const MOTES_PER_BIT = 8;
export const OPENING_MOTES = 16 * MOTES_PER_BIT;
export const CEILING_MOTES = 20 * MOTES_PER_BIT;
export const BEDROCK_MOTES = 14 * MOTES_PER_BIT;
export const RISE_MOTES = 5;
export const COOL_EVERY_MS = 8_000;
export const STILL_AFTER_MS = 120_000;
export const MAX_HEARTH_SINK = 10;

export const OPENING_CENTS = 0;
export const TREASURY_ADDRESS = "0xA2E54124772F858196B334e9E7080Cdf4b602Cb1" as Hex;

/**
 * Chain configuration (FIXED-DESIGN): env-selected, contract pinned.
 * VITE_CHAIN_ENV=mainnet|testnet (default testnet)
 * VITE_CONTRACT_ADDRESS=0x... (pinned; minting disabled until set)
 * VITE_DEPLOY_BLOCK=12345
 */
type ViteEnv = Record<string, string | undefined>;
const ENV: ViteEnv =
  (import.meta as unknown as { env?: ViteEnv }).env ?? {};

export const CHAIN_ENV: "mainnet" | "testnet" =
  ENV.VITE_CHAIN_ENV === "mainnet" ? "mainnet" : "testnet";
export const IS_MAINNET = CHAIN_ENV === "mainnet";

const pinned = (ENV.VITE_CONTRACT_ADDRESS ?? "").trim().toLowerCase();
export const CONTRACT_ADDRESS: Hex | null = /^0x[0-9a-f]{40}$/.test(pinned)
  ? (pinned as Hex)
  : null;
export const DEPLOY_BLOCK: number | null = (() => {
  const n = Number(ENV.VITE_DEPLOY_BLOCK);
  return Number.isInteger(n) && n >= 0 ? n : null;
})();

const MAINNET = {
  chainId: 4663,
  chainIdHex: "0x1237",
  chainName: "Robinhood Chain",
  rpcUrls: [
    "https://rpc.mainnet.chain.robinhood.com",
    "https://robinhood-rpc.publicnode.com",
  ],
  blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
} as const;

const TESTNET = {
  chainId: 46630,
  chainIdHex: "0xb626",
  chainName: "Robinhood Chain Testnet",
  rpcUrls: [
    "https://rpc.testnet.chain.robinhood.com/rpc",
    "https://robinhood-sepolia-rpc.publicnode.com",
    "https://robinhood-testnet.drpc.org",
  ],
  blockExplorerUrls: ["https://explorer.testnet.chain.robinhood.com"],
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
} as const;

export const ROBINHOOD = IS_MAINNET ? MAINNET : TESTNET;
export const SETTLEMENT_CHAIN_ID = ROBINHOOD.chainId;
export const SETTLEMENT_CHAIN_HEX = ROBINHOOD.chainIdHex;
export const NETWORK_LABEL = IS_MAINNET
  ? "Robinhood Chain Mainnet · Real ETH"
  : "Robinhood Chain Testnet · No real value";
export const NETWORK_SHORT = IS_MAINNET ? "Mainnet" : "Testnet";

/** Faucet exists on testnet only; never show it on mainnet. */
export const FAUCET_URL: string | null = IS_MAINNET
  ? null
  : "https://faucet.testnet.chain.robinhood.com";

export function explorerAddressUrl(address: string): string {
  return `${ROBINHOOD.blockExplorerUrls[0]}/address/${address}`;
}

export function explorerTxUrl(hash: string): string {
  return `${ROBINHOOD.blockExplorerUrls[0]}/tx/${hash}`;
}

export type CoilHead = {
  nextId: number;
  challenge: Hex;
  anchorMotes: number;
  lastMintMs: number;
  minted: number;
};

export function hearthBase(generation: number): number {
  const motes = (14 + generation) * MOTES_PER_BIT;
  return Math.min(CEILING_MOTES, Math.max(BEDROCK_MOTES, motes));
}

export function relaxedHearth(generation: number, idleMs: number): number {
  const base = hearthBase(generation);
  if (idleMs <= STILL_AFTER_MS) return base;
  const sink = Math.min(MAX_HEARTH_SINK, Math.floor((idleMs - STILL_AFTER_MS) / COOL_EVERY_MS));
  return Math.max(BEDROCK_MOTES, base - sink);
}

export function liveMotes(anchorMotes: number, lastMintMs: number, nowMs: number, generation: number): number {
  // No mint yet. Unix epoch is not "a long quiet stretch" — the opening heat stays put
  // until the first seal, so the first search is something you can watch.
  if (lastMintMs <= 0) return Math.min(CEILING_MOTES, Math.max(1, anchorMotes));
  const idle = Math.max(0, nowMs - lastMintMs);
  const cooled = Math.floor(idle / COOL_EVERY_MS);
  const raw = Math.min(CEILING_MOTES, anchorMotes - cooled);
  return Math.max(relaxedHearth(generation, idle), raw);
}

export function requiredBits(motes: number): number {
  if (motes <= 0) return 1;
  return Math.ceil(motes / MOTES_PER_BIT);
}

export function formatMotes(motes: number): string {
  const text = (motes / MOTES_PER_BIT).toFixed(3);
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

export function msUntilNextMote(lastMintMs: number, nowMs: number): number {
  const idle = Math.max(0, nowMs - lastMintMs);
  const into = idle % COOL_EVERY_MS;
  return into === 0 ? COOL_EVERY_MS : COOL_EVERY_MS - into;
}

/** Seats in one price step. The toll rises one cent after every 20 seals, not after every seal. */
export const SEATS_PER_STEP = 20;

/** Free for the first 20 seals. Then one cent per 20 seals already minted. Heat can only add. */
export function ashCents(minted: number): number {
  const count = Math.max(0, Math.floor(minted));
  return Math.floor(count / SEATS_PER_STEP);
}

export function tollCents(minted: number, motes: number): number {
  const ash = ashCents(minted);
  if (ash === 0) return 0;
  const scaled = Math.round((ash * motes) / OPENING_MOTES);
  return Math.max(ash, scaled);
}

export function tollWei(cents: number, ethUsd: number): string {
  if (!(ethUsd > 0) || cents <= 0) return "0";
  const usdCentsPerEth = Math.round(ethUsd * 100);
  if (usdCentsPerEth <= 0) return "0";
  const numerator = BigInt(cents) * 10n ** 18n;
  const denominator = BigInt(usdCentsPerEth);
  return ((numerator + denominator - 1n) / denominator).toString();
}

export function nextAnchor(live: number, extraZeros: number, nextGeneration: number | null): number {
  const damp = Math.min(RISE_MOTES - 1, Math.max(0, extraZeros));
  let lifted = live + (RISE_MOTES - damp);
  if (nextGeneration !== null) lifted = Math.max(lifted, hearthBase(nextGeneration));
  return Math.min(CEILING_MOTES, lifted);
}

export function advanceHead(head: CoilHead, nowMs: number, extraZeros: number, nextChallenge: Hex): CoilHead {
  const generation = generationOf(head.nextId);
  const live = liveMotes(head.anchorMotes, head.lastMintMs, nowMs, generation);
  const nextId = head.nextId + 1;
  const upcoming = nextId <= MAX_SUPPLY ? generationOf(nextId) : null;
  return {
    nextId,
    challenge: nextId > MAX_SUPPLY ? head.challenge : nextChallenge,
    anchorMotes: nextAnchor(live, extraZeros, upcoming),
    lastMintMs: nowMs,
    minted: head.minted + 1,
  };
}

export type OpenQuote = {
  soldOut: boolean;
  tokenId: number;
  generation: number;
  generationName: string;
  challenge: Hex;
  parentTokenId: number | null;
  liveMotes: number;
  bits: number;
  tollCents: number;
  hearthMotes: number;
  resting: boolean;
  /** True until the first seal. The wick does not cool during the opening. */
  fresh: boolean;
  msUntilNextMote: number;
};

export function quoteOpen(head: CoilHead, nowMs: number): OpenQuote {
  if (head.nextId > MAX_SUPPLY) {
    return {
      soldOut: true,
      tokenId: MAX_SUPPLY,
      generation: GENERATION_COUNT,
      generationName: GENERATION_NAMES[GENERATION_COUNT] ?? "Ouro",
      challenge: head.challenge,
      parentTokenId: MAX_SUPPLY,
      liveMotes: head.anchorMotes,
      bits: requiredBits(head.anchorMotes),
      tollCents: tollCents(head.minted, head.anchorMotes),
      hearthMotes: hearthBase(GENERATION_COUNT),
      resting: true,
      fresh: false,
      msUntilNextMote: 0,
    };
  }
  const generation = generationOf(head.nextId);
  const fresh = head.lastMintMs <= 0;
  const motes = liveMotes(head.anchorMotes, head.lastMintMs, nowMs, generation);
  const idle = fresh ? 0 : Math.max(0, nowMs - head.lastMintMs);
  const cooled = Math.min(CEILING_MOTES, head.anchorMotes - Math.floor(idle / COOL_EVERY_MS));
  const hearth = relaxedHearth(generation, idle);
  return {
    soldOut: false,
    tokenId: head.nextId,
    generation,
    generationName: GENERATION_NAMES[generation] ?? "Epoch",
    challenge: head.challenge,
    parentTokenId: head.nextId > 1 ? head.nextId - 1 : null,
    liveMotes: motes,
    bits: requiredBits(motes),
    tollCents: tollCents(head.minted, motes),
    hearthMotes: hearth,
    resting: fresh ? false : cooled <= hearth,
    fresh,
    msUntilNextMote: fresh ? 0 : msUntilNextMote(head.lastMintMs, nowMs),
  };
}

export function staleClaim(head: CoilHead, tokenId: number, challenge: string): boolean {
  if (head.nextId > MAX_SUPPLY) return true;
  if (tokenId !== head.nextId) return true;
  return challenge.toLowerCase() !== head.challenge.toLowerCase();
}

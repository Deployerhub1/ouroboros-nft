import type { Hex } from "./protocol.ts";
import {
  CLAIMABLE_SELECTOR,
  DISCOVERER_OF_SELECTOR,
  OWNER_OF_SELECTOR,
  HEAD_SELECTOR,
  MINT_SELECTOR,
  QUOTE_TOLL_SELECTOR,
  RUNTIME_BYTECODE,
  SEAL_MINTED_TOPIC,
  WITHDRAW_CLAIM_SELECTOR,
} from "./chain-artifact.ts";
import { CONTRACT_ADDRESS, ROBINHOOD, type CoilHead } from "./wick.ts";

export {
  CLAIMABLE_SELECTOR,
  HEAD_SELECTOR,
  MINT_SELECTOR,
  QUOTE_TOLL_SELECTOR,
  SEAL_MINTED_TOPIC,
  WITHDRAW_CLAIM_SELECTOR,
  DISCOVERER_OF_SELECTOR,
  OWNER_OF_SELECTOR,
};

export function encodeUint256(value: bigint): string {
  if (value < 0n || value >= 1n << 256n) throw new Error("Value does not fit a word.");
  return value.toString(16).padStart(64, "0");
}

export function encodeAddressWord(address: string): string {
  return encodeUint256(BigInt(address));
}

export function mintCalldata(nonce: bigint): Hex {
  return `${MINT_SELECTOR}${encodeUint256(nonce)}` as Hex;
}

export function runtimeMatches(code: string): boolean {
  return code.toLowerCase() === RUNTIME_BYTECODE.toLowerCase();
}

export function sealLogMatches(
  logs: { topics?: string[]; address?: string }[] | undefined,
  tokenId: number,
  finder: string,
  contract?: string | null,
): boolean {
  const wantId = encodeUint256(BigInt(tokenId));
  const wantFinder = encodeUint256(BigInt(finder));
  return (logs ?? []).some((log) => {
    if (contract && (log.address ?? "").toLowerCase() !== contract.toLowerCase()) return false;
    const topics = log.topics ?? [];
    return (
      topics[0]?.toLowerCase() === SEAL_MINTED_TOPIC &&
      topics[1]?.toLowerCase() === `0x${wantId}` &&
      topics[2]?.toLowerCase() === `0x${wantFinder}`
    );
  });
}

/* ------------------------------------------------------------------ */
/* Read-only RPC against the configured Robinhood Chain network.       */
/* The pinned contract is the source of truth for head and price.      */
/* ------------------------------------------------------------------ */

const RPC_TIMEOUT_MS = 8_000;
// Remember the endpoint that last answered so a dead one is not retried
// first on every call; failures rotate to the next fallback.
let rpcStartIndex = 0;

export async function rpcCall<T = unknown>(
  method: string,
  params: unknown[],
): Promise<T> {
  let last: unknown = null;
  const urls = ROBINHOOD.rpcUrls;
  for (let i = 0; i < urls.length; i++) {
    const index = (rpcStartIndex + i) % urls.length;
    const url = urls[index]!;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      if (!response.ok) {
        last = new Error(`RPC ${response.status}`);
        continue;
      }
      const body = (await response.json()) as {
        result?: T;
        error?: { message?: string };
      };
      if (body.error) {
        last = new Error(body.error.message ?? "RPC error");
        continue;
      }
      rpcStartIndex = index;
      return body.result as T;
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof Error ? last : new Error("Robinhood Chain did not answer.");
}

export async function ethCall(
  to: string,
  data: string,
  block: string = "latest",
): Promise<string> {
  const result = await rpcCall<string>("eth_call", [{ to, data }, block]);
  if (typeof result !== "string") throw new Error("The contract did not answer.");
  return result;
}

export function wordsOf(hex: string): bigint[] {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  const words: bigint[] = [];
  for (let i = 0; i + 64 <= body.length; i += 64) {
    words.push(BigInt(`0x${body.slice(i, i + 64)}`));
  }
  return words;
}

export type ChainHead = CoilHead & { blockNumber: number };

/** head() -> (nextId, challenge, anchorMotes, lastMintAt, minted) */
export async function readChainHead(
  contract: string = CONTRACT_ADDRESS ?? "",
): Promise<ChainHead> {
  if (!contract) throw new Error("Contract not pinned yet.");
  const [raw, blockHex] = await Promise.all([
    ethCall(contract, HEAD_SELECTOR),
    rpcCall<string>("eth_blockNumber", []),
  ]);
  const body = raw.startsWith("0x") ? raw.slice(2) : raw;
  if (body.length < 64 * 5) throw new Error("The collection head is incomplete.");
  const words = wordsOf(raw);
  return {
    nextId: Number(words[0]),
    challenge: `0x${body.slice(64, 128)}` as Hex,
    anchorMotes: Number(words[2]),
    lastMintMs: Number(words[3]) * 1000,
    minted: Number(words[4]),
    blockNumber: Number(BigInt(blockHex)),
  };
}

export type TollQuote = {
  cents: number;
  requiredWei: bigint;
  motes: number;
  bits: number;
};

/** quoteToll() -> (cents, requiredWei, motes, bits). Contract-priced; no spot fallback. */
export async function readQuoteToll(
  contract: string = CONTRACT_ADDRESS ?? "",
): Promise<TollQuote> {
  if (!contract) throw new Error("Contract not pinned yet.");
  const words = wordsOf(await ethCall(contract, QUOTE_TOLL_SELECTOR));
  if (words.length < 4) throw new Error("The price quote is incomplete.");
  return {
    cents: Number(words[0]),
    requiredWei: words[1]!,
    motes: Number(words[2]),
    bits: Number(words[3]),
  };
}

export async function readClaimable(
  who: string,
  contract: string = CONTRACT_ADDRESS ?? "",
): Promise<bigint> {
  if (!contract) return 0n;
  const words = wordsOf(
    await ethCall(contract, `${CLAIMABLE_SELECTOR}${encodeAddressWord(who)}`),
  );
  return words[0] ?? 0n;
}

function addressWord(raw: string): string | null {
  const body = raw.startsWith("0x") ? raw.slice(2) : raw;
  if (body.length < 64) return null;
  const addr = `0x${body.slice(24, 64)}`.toLowerCase();
  return /^0x0{40}$/.test(addr) ? null : addr;
}

/** ownerOf(tokenId); null when the seal does not exist yet or RPC fails. */
export async function readOwnerOf(
  tokenId: number,
  contract: string = CONTRACT_ADDRESS ?? "",
): Promise<string | null> {
  if (!contract) return null;
  try {
    return addressWord(
      await ethCall(contract, `${OWNER_OF_SELECTOR}${encodeUint256(BigInt(tokenId))}`),
    );
  } catch {
    return null;
  }
}

/** discovererOf(tokenId) — original minter, unchanged by transfers. */
export async function readDiscovererOf(
  tokenId: number,
  contract: string = CONTRACT_ADDRESS ?? "",
): Promise<string | null> {
  if (!contract) return null;
  try {
    return addressWord(
      await ethCall(contract, `${DISCOVERER_OF_SELECTOR}${encodeUint256(BigInt(tokenId))}`),
    );
  } catch {
    return null;
  }
}

export function withdrawClaimCalldata(): Hex {
  return WITHDRAW_CLAIM_SELECTOR as Hex;
}

export type TxReceipt = {
  status: string;
  blockNumber: string;
  contractAddress?: string | null;
  logs?: { topics?: string[]; address?: string; data?: string }[];
};

export async function getReceipt(txHash: string): Promise<TxReceipt | null> {
  return rpcCall<TxReceipt | null>("eth_getTransactionReceipt", [txHash]);
}

/**
 * Wait until the receipt exists and has `confirmations` blocks on top.
 * Returns the receipt, or null on timeout (tx may still land).
 */
export async function waitForReceipt(
  txHash: string,
  opts: { confirmations?: number; timeoutMs?: number; pollMs?: number } = {},
): Promise<TxReceipt | null> {
  const confirmations = opts.confirmations ?? 2;
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const pollMs = opts.pollMs ?? 1_500;
  const started = Date.now();
  let receiptSeen = 0;
  let depthFailures = 0;
  while (Date.now() - started < timeoutMs) {
    try {
      const receipt = await getReceipt(txHash);
      if (receipt) {
        if (receipt.status !== "0x1") return receipt;
        receiptSeen += 1;
        if (confirmations <= 1) return receipt;
        try {
          const headHex = await rpcCall<string>("eth_blockNumber", []);
          const depth = Number(BigInt(headHex)) - Number(BigInt(receipt.blockNumber)) + 1;
          if (depth >= confirmations) return receipt;
          depthFailures = 0;
        } catch {
          depthFailures += 1;
          // A successful receipt seen twice is proof enough if the depth
          // check itself keeps failing — never hang on eth_blockNumber.
          if (receiptSeen >= 2 && depthFailures >= 2) return receipt;
        }
      }
    } catch {
      // Transient RPC trouble: keep waiting until timeout.
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return null;
}

/** Best-effort gas estimate in wei (gas units x current gas price). Null if not estimable. */
export async function estimateGasWei(args: {
  from: string;
  to: string;
  data: string;
  valueWei: bigint;
}): Promise<bigint | null> {
  try {
    const [gasHex, priceHex] = await Promise.all([
      rpcCall<string>("eth_estimateGas", [
        {
          from: args.from,
          to: args.to,
          data: args.data,
          value: `0x${args.valueWei.toString(16)}`,
        },
      ]),
      rpcCall<string>("eth_gasPrice", []),
    ]);
    return BigInt(gasHex) * BigInt(priceHex);
  } catch {
    return null;
  }
}

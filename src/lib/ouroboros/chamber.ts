import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Sql } from "@/lib/db";
import {
  MAX_SUPPLY,
  challengeFor,
  derive,
  generationOf,
  isAddress,
  isBytes32,
  leadingZeroBitsHex,
  normalizeAddress,
  type Hex,
} from "./protocol.ts";
import { HEAD_SELECTOR, SEAL_MINTED_TOPIC, mintCalldata } from "./chain.ts";
import { loopPulse, type LoopPulse } from "./loop-book.ts";
import type { Discovery } from "./types.ts";
import {
  OPENING_MOTES,
  TREASURY_ADDRESS,
  liveMotes,
  nextAnchor,
  requiredBits,
  tollCents,
} from "./wick.ts";

/**
 * Chain is truth.
 *
 * The pinned contract (env CONTRACT_ADDRESS) is the only collection. This
 * server syncs its SealMinted logs — including direct contract mints that
 * never touched this site — into `discoveries` as a read cache, and caches
 * the contract head() in `coil`. Nothing here deletes or resets discoveries,
 * decides a winner, prices ETH, or gates a mint on an off-chain quote: the
 * contract enforces the toll via its price feed.
 *
 * Env (server):
 *   CONTRACT_ADDRESS   pinned collection address (unset = not pinned yet)
 *   DEPLOY_BLOCK       first block to sync logs from (default 0; set it)
 *   RPC_URL            comma-separated RPC endpoints
 *                      (default: Robinhood Chain testnet public RPCs)
 *   CHAIN_ID           expected chain id (default 46630 testnet)
 *   CLAIM_CONFIRMATIONS confirmations required by claimSeal (default 2)
 */

export type ChamberSnapshot = {
  /** Most recent discoveries (up to 50), ascending by token id. */
  discoveries: Discovery[];
  /** Total synced discoveries for the pinned contract. */
  totalDiscoveries: number;
  nextId: number;
  challenge: Hex;
  anchorMotes: number;
  lastMintMs: number;
  minted: number;
  treasury: Hex;
  /** Display-only legacy fields. The server no longer prices ETH. */
  ethUsd: number;
  ethUsdLive: boolean;
  serverNow: number;
  loop: LoopPulse;
  contractAddress: Hex | null;
  /** True when CONTRACT_ADDRESS is pinned in server env. */
  pinned: boolean;
  chainId: number;
  lastSyncedBlock: number;
  syncError: string | null;
};

type ClaimFailure = {
  ok: false;
  code: "race" | "invalid" | "soldout" | "payment";
  reason: string;
  chamber: ChamberSnapshot;
};

const claimInput = z.object({
  tokenId: z.number().int().min(1).max(MAX_SUPPLY),
  nonce: z.string().regex(/^\d+$/),
  scanOrigin: z.string().regex(/^\d+$/).optional().default("0"),
  secret: z.string().optional().default(""),
  commitment: z.string().optional().default(""),
  finder: z.string(),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  localAttempts: z.number().int().min(0).max(1_000_000_000).optional().default(0),
  elapsedMs: z.number().min(0).max(86_400_000).optional().default(0),
});

const pageInput = z.object({
  limit: z.number().int().min(1).max(500).optional().default(100),
  offset: z.number().int().min(0).optional().default(0),
  /** Optional Collection filters; omitted = unfiltered (backward compatible). */
  generation: z.number().int().min(1).max(5).optional(),
  difficulty: z.number().int().min(0).max(256).optional(),
  finder: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
});

const ZERO_HASH = `0x${"00".repeat(32)}` as Hex;
const RECENT_LIMIT = 50;
const LOG_CHUNK_BLOCKS = 2_000;
const MIN_LOG_CHUNK_BLOCKS = 100;
const MAX_CHUNKS_PER_SYNC = 50;
// Adaptive retries (halving a rejected range) get their own budget so a
// picky RPC cannot starve forward progress, but a sync still terminates.
const MAX_LOG_ATTEMPTS_PER_SYNC = 200;
const MAINNET_RPC_FALLBACK = "https://robinhood-rpc.publicnode.com";
const SYNC_THROTTLE_MS = 3_000;

type ServerConfig = {
  contract: Hex | null;
  deployBlock: number;
  rpcUrls: string[];
  chainId: number;
  confirmations: number;
};

function envValue(key: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

function serverConfig(): ServerConfig {
  const rawContract = envValue("CONTRACT_ADDRESS") ?? envValue("VITE_CONTRACT_ADDRESS");
  const contract =
    rawContract && isAddress(rawContract.toLowerCase())
      ? (rawContract.toLowerCase() as Hex)
      : null;
  const deployBlock = Math.max(0, Math.floor(Number(envValue("DEPLOY_BLOCK") ?? "0")) || 0);
  const rpcUrls = (envValue("RPC_URL") ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  const chainId = Math.floor(Number(envValue("CHAIN_ID") ?? "46630")) || 46630;
  const confirmations = Math.max(
    1,
    Math.floor(Number(envValue("CLAIM_CONFIRMATIONS") ?? "2")) || 2,
  );
  const configuredRpcUrls =
    rpcUrls.length > 0
      ? rpcUrls
      : chainId === 4663
        ? ["https://rpc.mainnet.chain.robinhood.com"]
        : [
            "https://rpc.testnet.chain.robinhood.com/rpc",
            "https://robinhood-sepolia-rpc.publicnode.com",
            "https://robinhood-testnet.drpc.org",
          ];
  // Mainnet always gets a second endpoint to rotate to: a single public RPC
  // rejecting eth_getLogs must not freeze the whole Collection indexer.
  if (chainId === 4663 && !configuredRpcUrls.includes(MAINNET_RPC_FALLBACK)) {
    configuredRpcUrls.push(MAINNET_RPC_FALLBACK);
  }
  return {
    contract,
    deployBlock,
    rpcUrls: configuredRpcUrls,
    chainId,
    confirmations,
  };
}

async function database(): Promise<Sql> {
  const { getSql } = await import("@/lib/db");
  return getSql();
}

// ---------------------------------------------------------------------------
// RPC
// ---------------------------------------------------------------------------

// Remember the endpoint that last answered; failures rotate to the next
// configured RPC instead of hammering a dead/rejecting one first every call.
let rpcStartIndex = 0;

async function rpc(
  config: ServerConfig,
  method: string,
  params: unknown[],
  timeoutMs = 8_000,
): Promise<unknown> {
  let last = "Robinhood Chain did not answer.";
  const urls = config.rpcUrls;
  for (let i = 0; i < urls.length; i++) {
    const index = (rpcStartIndex + i) % urls.length;
    const url = urls[index]!;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        last = `RPC ${response.status} from ${url}`;
        continue;
      }
      const body = (await response.json()) as { result?: unknown; error?: { message?: string } };
      if (body.error) {
        last = body.error.message ?? last;
        continue;
      }
      rpcStartIndex = index;
      return body.result ?? null;
    } catch (error) {
      last = error instanceof Error ? error.message : last;
      continue;
    }
  }
  throw new Error(last);
}

function hexToNumber(value: unknown): number {
  if (typeof value !== "string") return NaN;
  return Number(BigInt(value));
}

function wordAt(body: string, index: number): bigint {
  const slice = body.slice(index * 64, index * 64 + 64);
  if (slice.length !== 64) throw new Error("Short word.");
  return BigInt(`0x${slice}`);
}

// ---------------------------------------------------------------------------
// Schema (additive only; mirrors migrations/0005_chain_sync.sql + 0006 index)
// ---------------------------------------------------------------------------

let schemaReady = false;

async function ensureSchema(sql: Sql): Promise<void> {
  if (schemaReady) return;
  // Fresh production DBs (e.g. a new Neon DATABASE_URL) may have no tables
  // at all — migrations are not guaranteed to have run. Create the full
  // schema first (mirrors migrations 0002/0003_loop/0004/0005), then keep
  // the additive alters below for older DBs missing newer columns.
  // Upsert conflict target is token_id (primary key); dna stays unique.
  await sql`
    create table if not exists discoveries (
      token_id integer primary key,
      generation integer not null,
      difficulty integer not null,
      nonce text not null,
      scan_origin text not null,
      embryo text not null,
      dna text not null unique,
      echo text not null,
      challenge text not null,
      extra_zeros integer not null,
      local_attempts integer not null,
      elapsed_ms integer not null,
      commitment text not null,
      finder text not null,
      claimed_at_ms bigint not null,
      toll_cents integer not null,
      toll_wei text not null,
      eth_usd text not null,
      toll_status text not null,
      tx_hash text,
      loop_id integer,
      loop_cents integer not null default 0,
      dev_cents integer not null default 0,
      loop_wei text not null default '0',
      dev_wei text not null default '0',
      loop_credited boolean not null default false,
      contract_address text,
      block_number bigint,
      anchor_after_motes integer
    )`;
  await sql`
    create table if not exists coil (
      id integer primary key,
      next_id integer not null,
      challenge text not null,
      anchor_motes integer not null,
      last_mint_ms bigint not null,
      minted integer not null,
      contract_address text,
      chain_id integer,
      last_synced_block bigint not null default 0
    )`;
  await sql`alter table discoveries add column if not exists loop_id integer`;
  await sql`alter table discoveries add column if not exists loop_cents integer not null default 0`;
  await sql`alter table discoveries add column if not exists dev_cents integer not null default 0`;
  await sql`alter table discoveries add column if not exists loop_wei text not null default '0'`;
  await sql`alter table discoveries add column if not exists dev_wei text not null default '0'`;
  await sql`alter table discoveries add column if not exists loop_credited boolean not null default false`;
  await sql`alter table discoveries add column if not exists contract_address text`;
  await sql`alter table discoveries add column if not exists block_number bigint`;
  await sql`alter table discoveries add column if not exists anchor_after_motes integer`;
  await sql`alter table coil add column if not exists contract_address text`;
  await sql`alter table coil add column if not exists chain_id integer`;
  await sql`alter table coil add column if not exists last_synced_block bigint not null default 0`;
  await sql`create index if not exists discoveries_contract_token_idx on discoveries (lower(contract_address), token_id)`;
  await sql`
    insert into coil (id, next_id, challenge, anchor_motes, last_mint_ms, minted)
    values (1, 1, ${challengeFor({ tokenId: 1 })}, ${OPENING_MOTES}, 0, 0)
    on conflict (id) do nothing
  `;
  schemaReady = true;
}

// ---------------------------------------------------------------------------
// Discovery rows
// ---------------------------------------------------------------------------

type DiscoveryRow = {
  token_id: number;
  generation: number;
  difficulty: number;
  nonce: string;
  scan_origin: string;
  embryo: string;
  dna: string;
  echo: string;
  challenge: string;
  extra_zeros: number;
  local_attempts: number;
  elapsed_ms: number;
  commitment: string;
  finder: string;
  claimed_at_ms: number;
  toll_cents: number;
  toll_wei: string;
  eth_usd: string;
  toll_status: string;
  tx_hash: string | null;
  loop_wei: string | null;
  dev_wei: string | null;
  block_number: number | null;
  contract_address: string | null;
  anchor_after_motes: number | null;
};

const DISCOVERY_COLUMNS = `
  token_id, generation, difficulty, nonce, scan_origin, embryo, dna, echo, challenge,
  extra_zeros, local_attempts, elapsed_ms, commitment, finder, claimed_at_ms,
  toll_cents, toll_wei, eth_usd, toll_status, tx_hash, loop_wei, dev_wei,
  block_number, contract_address, anchor_after_motes
`;

function mapDiscovery(row: DiscoveryRow): Discovery | null {
  if (!isBytes32(row.embryo) || !isBytes32(row.dna) || !isBytes32(row.echo)) return null;
  if (!isBytes32(row.challenge) || !isBytes32(row.commitment)) return null;
  if (!isAddress(row.finder)) return null;
  return {
    tokenId: Number(row.token_id),
    generation: Number(row.generation),
    difficulty: Number(row.difficulty),
    nonce: String(row.nonce),
    scanOrigin: String(row.scan_origin),
    embryo: row.embryo as Hex,
    dna: row.dna as Hex,
    echo: row.echo as Hex,
    challenge: row.challenge as Hex,
    extraZeros: Number(row.extra_zeros),
    localAttempts: Number(row.local_attempts),
    elapsedMs: Number(row.elapsed_ms),
    commitment: row.commitment as Hex,
    finder: row.finder.toLowerCase() as Hex,
    claimedAt: Number(row.claimed_at_ms),
    tollCents: Number(row.toll_cents),
    tollWei: String(row.toll_wei),
    ethUsd: "0",
    tollStatus: "settled",
    txHash: row.tx_hash,
    loopWei: row.loop_wei ?? undefined,
    devWei: row.dev_wei ?? undefined,
    blockNumber: row.block_number === null ? null : Number(row.block_number),
    contractAddress:
      row.contract_address && isAddress(row.contract_address)
        ? (row.contract_address.toLowerCase() as Hex)
        : null,
  };
}

async function readDiscovery(sql: Sql, contract: Hex, tokenId: number): Promise<Discovery | null> {
  const rows = await sql.query<DiscoveryRow>(
    `select ${DISCOVERY_COLUMNS} from discoveries
     where token_id = $1 and lower(contract_address) = $2`,
    [tokenId, contract],
  );
  const row = rows[0];
  return row ? mapDiscovery(row) : null;
}

// ---------------------------------------------------------------------------
// Chain sync: SealMinted logs + head() into the DB cache
// ---------------------------------------------------------------------------

type SealLog = {
  address?: string;
  topics?: string[];
  data?: string;
  blockNumber?: string;
  transactionHash?: string;
  logIndex?: string;
};

type ParsedSeal = {
  tokenId: number;
  finder: Hex;
  dna: Hex;
  nonce: bigint;
  loopWei: bigint;
  devWei: bigint;
  blockNumber: number;
  txHash: string;
};

function parseSealLog(log: SealLog, contract: Hex): ParsedSeal | null {
  if ((log.address ?? "").toLowerCase() !== contract) return null;
  const topics = log.topics ?? [];
  if (topics[0]?.toLowerCase() !== SEAL_MINTED_TOPIC.toLowerCase()) return null;
  if (!topics[1] || !topics[2] || !log.data || !log.transactionHash) return null;
  const body = log.data.startsWith("0x") ? log.data.slice(2) : log.data;
  if (body.length < 64 * 4) return null;
  const tokenId = Number(BigInt(topics[1]));
  if (!Number.isInteger(tokenId) || tokenId < 1 || tokenId > MAX_SUPPLY) return null;
  const finder = `0x${topics[2].slice(-40)}`.toLowerCase();
  if (!isAddress(finder)) return null;
  const dna = `0x${body.slice(0, 64)}`.toLowerCase();
  if (!isBytes32(dna)) return null;
  return {
    tokenId,
    finder: finder as Hex,
    dna: dna as Hex,
    nonce: wordAt(body, 1),
    loopWei: wordAt(body, 2),
    devWei: wordAt(body, 3),
    blockNumber: hexToNumber(log.blockNumber),
    txHash: log.transactionHash.toLowerCase(),
  };
}

type SyncState = { at: number; error: string | null; lastSyncedBlock: number };
let syncFlight: Promise<SyncState> | null = null;
let lastSync: SyncState = { at: 0, error: null, lastSyncedBlock: 0 };

async function blockTimestampMs(
  config: ServerConfig,
  blockNumber: number,
  cache: Map<number, number>,
): Promise<number> {
  const cached = cache.get(blockNumber);
  if (cached !== undefined) return cached;
  const block = (await rpc(config, "eth_getBlockByNumber", [
    `0x${blockNumber.toString(16)}`,
    false,
  ])) as { timestamp?: string } | null;
  const ms = block?.timestamp ? hexToNumber(block.timestamp) * 1000 : 0;
  cache.set(blockNumber, ms);
  return ms;
}

/**
 * Upsert parsed seals in token order, reconstructing challenge/embryo/echo
 * and the wick state at each mint so difficulty/tollCents display truthfully.
 * Reconstruction resumes from the previous row's anchor_after_motes when the
 * batch does not start at seal 1; if that state is unknown, difficulty falls
 * back to the echo's zero count (extraZeros 0) rather than inventing a bar.
 */
async function upsertSeals(
  sql: Sql,
  config: ServerConfig,
  seals: ParsedSeal[],
  local?: { scanOrigin: string; commitment: string; localAttempts: number; elapsedMs: number },
): Promise<void> {
  if (!config.contract || seals.length === 0) return;
  const contract = config.contract;
  const ordered = [...seals].sort((a, b) => a.tokenId - b.tokenId);
  const tsCache = new Map<number, number>();

  let anchor: number | null = null;
  let lastMintMs = 0;
  let parent: { dna: Hex; nonce: bigint; generation: number } | null = null;

  const first = ordered[0]!;
  if (first.tokenId === 1) {
    anchor = OPENING_MOTES;
    lastMintMs = 0;
  } else {
    const prevRows = await sql.query<DiscoveryRow>(
      `select ${DISCOVERY_COLUMNS} from discoveries
       where token_id = $1 and lower(contract_address) = $2`,
      [first.tokenId - 1, contract],
    );
    const prev = prevRows[0];
    if (prev && isBytes32(prev.dna)) {
      parent = {
        dna: prev.dna as Hex,
        nonce: BigInt(prev.nonce),
        generation: Number(prev.generation),
      };
      if (prev.anchor_after_motes !== null) {
        anchor = Number(prev.anchor_after_motes);
        lastMintMs = Number(prev.claimed_at_ms);
      }
    }
  }

  for (const seal of ordered) {
    const generation = generationOf(seal.tokenId);
    const claimedAt = await blockTimestampMs(config, seal.blockNumber, tsCache);
    const challenge: Hex =
      seal.tokenId === 1
        ? challengeFor({
            tokenId: 1,
            chainId: config.chainId,
            contractAddress: contract as Hex,
          })
        : parent
          ? challengeFor({
              tokenId: seal.tokenId,
              parentDna: parent.dna,
              parentNonce: parent.nonce,
              parentGeneration: parent.generation,
            })
          : ZERO_HASH;
    const parts =
      challenge === ZERO_HASH
        ? { embryo: ZERO_HASH, dna: seal.dna, echo: ZERO_HASH }
        : derive(challenge, seal.tokenId, generation, seal.nonce);
    const zeros = parts.echo === ZERO_HASH ? 0 : leadingZeroBitsHex(parts.echo);

    let difficulty = zeros;
    let extraZeros = 0;
    let cents = seal.loopWei + seal.devWei === 0n ? 0 : Math.floor((seal.tokenId - 1) / 20);
    let anchorAfter: number | null = null;
    if (anchor !== null && claimedAt > 0) {
      const live = liveMotes(anchor, lastMintMs, claimedAt, generation);
      const bits = requiredBits(live);
      difficulty = Math.min(bits, zeros);
      extraZeros = Math.max(0, zeros - bits);
      cents = tollCents(seal.tokenId - 1, live);
      anchorAfter = nextAnchor(
        live,
        extraZeros,
        seal.tokenId < MAX_SUPPLY ? generationOf(seal.tokenId + 1) : null,
      );
      anchor = anchorAfter;
      lastMintMs = claimedAt;
    }

    const tollWei = (seal.loopWei + seal.devWei).toString();
    try {
      await sql`
        insert into discoveries (
          token_id, generation, difficulty, nonce, scan_origin, embryo, dna, echo,
          challenge, extra_zeros, local_attempts, elapsed_ms, commitment, finder,
          claimed_at_ms, toll_cents, toll_wei, eth_usd, toll_status, tx_hash,
          loop_id, loop_cents, dev_cents, loop_wei, dev_wei, loop_credited,
          contract_address, block_number, anchor_after_motes
        ) values (
          ${seal.tokenId}, ${generation}, ${difficulty}, ${seal.nonce.toString()},
          ${local?.scanOrigin ?? "0"}, ${parts.embryo}, ${seal.dna}, ${parts.echo},
          ${challenge}, ${extraZeros}, ${local?.localAttempts ?? 0},
          ${Math.round(local?.elapsedMs ?? 0)},
          ${local && isBytes32(local.commitment) ? local.commitment : ZERO_HASH},
          ${seal.finder}, ${claimedAt}, ${cents}, ${tollWei}, ${"0"}, ${"settled"},
          ${seal.txHash}, ${Math.floor((seal.tokenId - 1) / 500) + 1},
          ${Math.floor((cents * 4000) / 10000)}, ${cents - Math.floor((cents * 4000) / 10000)},
          ${seal.loopWei.toString()}, ${seal.devWei.toString()}, ${true},
          ${contract}, ${seal.blockNumber}, ${anchorAfter}
        )
        on conflict (token_id) do update set
          generation = excluded.generation,
          difficulty = excluded.difficulty,
          nonce = excluded.nonce,
          embryo = excluded.embryo,
          dna = excluded.dna,
          echo = excluded.echo,
          challenge = excluded.challenge,
          extra_zeros = excluded.extra_zeros,
          finder = excluded.finder,
          claimed_at_ms = excluded.claimed_at_ms,
          toll_cents = excluded.toll_cents,
          toll_wei = excluded.toll_wei,
          toll_status = 'settled',
          tx_hash = excluded.tx_hash,
          loop_id = excluded.loop_id,
          loop_cents = excluded.loop_cents,
          dev_cents = excluded.dev_cents,
          loop_wei = excluded.loop_wei,
          dev_wei = excluded.dev_wei,
          loop_credited = true,
          contract_address = excluded.contract_address,
          block_number = excluded.block_number,
          anchor_after_motes = excluded.anchor_after_motes,
          scan_origin = case when discoveries.local_attempts > 0
            then discoveries.scan_origin else excluded.scan_origin end,
          local_attempts = case when discoveries.local_attempts > 0
            then discoveries.local_attempts else excluded.local_attempts end,
          elapsed_ms = case when discoveries.local_attempts > 0
            then discoveries.elapsed_ms else excluded.elapsed_ms end,
          commitment = case when discoveries.local_attempts > 0
            then discoveries.commitment else excluded.commitment end
      `;
    } catch {
      // A legacy row with the same DNA under another token id can trip the
      // dna unique constraint. Skip that row; never delete anything to fit.
      continue;
    }
    parent = { dna: seal.dna, nonce: seal.nonce, generation };
  }
}

async function persistHead(
  sql: Sql,
  config: ServerConfig,
  contract: Hex,
  cursor: number,
): Promise<void> {
  const raw = await rpc(config, "eth_call", [{ to: contract, data: HEAD_SELECTOR }, "latest"]);
  if (typeof raw !== "string" || !raw.startsWith("0x")) {
    throw new Error("The collection did not answer head().");
  }
  const body = raw.slice(2);
  if (body.length < 64 * 5) throw new Error("The collection head is incomplete.");
  const nextId = Number(wordAt(body, 0));
  const challenge = `0x${body.slice(64, 128)}`.toLowerCase();
  const anchorMotes = Number(wordAt(body, 2));
  const mintedAt = Number(wordAt(body, 3));
  const minted = Number(wordAt(body, 4));
  if (!isBytes32(challenge)) throw new Error("The collection challenge is not a hash.");
  // Setting contract_address here (before any log sync) is what lets the
  // snapshot's cacheMatches check trust minted/nextId/challenge even when
  // eth_getLogs is failing — otherwise a contract switch (testnet -> mainnet)
  // leaves the old coil row in place and the UI reports a fake 0 minted.
  await sql`
    update coil
    set next_id = ${nextId}, challenge = ${challenge}, anchor_motes = ${anchorMotes},
        last_mint_ms = ${mintedAt > 0 ? mintedAt * 1000 : 0}, minted = ${minted},
        contract_address = ${contract}, chain_id = ${config.chainId},
        last_synced_block = ${cursor}
    where id = 1
  `;
}

async function syncChain(sql: Sql, config: ServerConfig): Promise<SyncState> {
  if (!config.contract) {
    return { at: Date.now(), error: null, lastSyncedBlock: 0 };
  }
  const contract = config.contract;
  let cursor = config.deployBlock - 1;
  const failures: string[] = [];
  try {
    const chainId = hexToNumber(await rpc(config, "eth_chainId", []));
    if (chainId !== config.chainId) {
      throw new Error(
        `RPC is on chain ${chainId}, expected ${config.chainId}. Check RPC_URL/CHAIN_ID.`,
      );
    }
    const latest = hexToNumber(await rpc(config, "eth_blockNumber", []));
    const confirmedHead = latest - config.confirmations + 1;

    const [coil] = await sql<{
      contract_address: string | null;
      last_synced_block: number;
    }>`select contract_address, last_synced_block from coil where id = 1`;
    const sameContract = (coil?.contract_address ?? "").toLowerCase() === contract;
    // Discoveries are filtered by contract_address everywhere they are read,
    // so a contract switch never needs a reset/delete — just restart the log
    // cursor at the new contract's deploy block.
    cursor = sameContract
      ? Math.max(config.deployBlock - 1, Number(coil?.last_synced_block ?? 0))
      : config.deployBlock - 1;

    // 1) Head FIRST, persisted immediately. Minted/nextId/challenge must be
    //    truthful even if log sync below fails outright.
    try {
      await persistHead(sql, config, contract, cursor);
    } catch (error) {
      const message = error instanceof Error ? error.message : "head() sync failed.";
      console.error(`[ouroboros sync] head() failed for ${contract}: ${message}`);
      failures.push(message);
    }

    // 2) Confirmed SealMinted logs, adaptive chunk size: public RPCs cap
    //    eth_getLogs ranges/timeouts differently, so on rejection halve the
    //    range (floor 100 blocks) and retry the same range; grow back toward
    //    2,000 after successes. rpc() rotates endpoints on each attempt.
    let chunkSize = LOG_CHUNK_BLOCKS;
    let chunks = 0;
    let attempts = 0;
    while (
      cursor < confirmedHead &&
      chunks < MAX_CHUNKS_PER_SYNC &&
      attempts < MAX_LOG_ATTEMPTS_PER_SYNC
    ) {
      const from = cursor + 1;
      const to = Math.min(confirmedHead, from + chunkSize - 1);
      attempts++;
      let logs: SealLog[] | null;
      try {
        logs = (await rpc(config, "eth_getLogs", [
          {
            address: contract,
            topics: [SEAL_MINTED_TOPIC],
            fromBlock: `0x${from.toString(16)}`,
            toBlock: `0x${to.toString(16)}`,
          },
        ])) as SealLog[] | null;
      } catch (error) {
        const message = error instanceof Error ? error.message : "eth_getLogs failed.";
        if (chunkSize > MIN_LOG_CHUNK_BLOCKS) {
          chunkSize = Math.max(MIN_LOG_CHUNK_BLOCKS, Math.floor(chunkSize / 2));
          console.error(
            `[ouroboros sync] eth_getLogs ${from}-${to} failed (${message}); retrying with ${chunkSize}-block chunks`,
          );
          continue;
        }
        console.error(
          `[ouroboros sync] eth_getLogs ${from}-${to} failed at minimum chunk size: ${message}`,
        );
        failures.push(message);
        break;
      }
      const seals = (logs ?? [])
        .map((log) => parseSealLog(log, contract))
        .filter((seal): seal is ParsedSeal => seal !== null);
      await upsertSeals(sql, config, seals);
      cursor = to;
      chunks++;
      chunkSize = Math.min(LOG_CHUNK_BLOCKS, chunkSize * 2);
      await sql`
        update coil
        set contract_address = ${contract}, chain_id = ${config.chainId},
            last_synced_block = ${cursor}
        where id = 1
      `;
    }
    if (cursor < confirmedHead && failures.length === 0) {
      // Backfill still in progress (chunk budget spent): not an error, but
      // surface it so the UI can say "catching up" instead of implying the
      // indexed rows are the whole collection.
      failures.push(
        `Collection indexer is catching up (synced to block ${cursor} of ${confirmedHead}).`,
      );
    }

    // 3) Refresh head again so minted reflects mints that landed during the
    //    log sync. Best-effort: the head from step 1 is already persisted.
    try {
      await persistHead(sql, config, contract, cursor);
    } catch (error) {
      const message = error instanceof Error ? error.message : "head() refresh failed.";
      console.error(`[ouroboros sync] head() refresh failed for ${contract}: ${message}`);
      if (failures.length === 0) failures.push(message);
    }

    return {
      at: Date.now(),
      error: failures.length > 0 ? failures.join(" ") : null,
      lastSyncedBlock: cursor,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Chain sync failed.";
    console.error(`[ouroboros sync] sync failed for ${contract}: ${message}`);
    return {
      at: Date.now(),
      error: message,
      lastSyncedBlock: Math.max(cursor, lastSync.lastSyncedBlock),
    };
  }
}

async function sharedSync(sql: Sql, config: ServerConfig, force = false): Promise<SyncState> {
  if (!force && Date.now() - lastSync.at < SYNC_THROTTLE_MS) return lastSync;
  if (syncFlight) return syncFlight;
  syncFlight = syncChain(sql, config)
    .then((state) => {
      lastSync = state;
      return state;
    })
    .finally(() => {
      syncFlight = null;
    });
  return syncFlight;
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

async function readSnapshot(sql: Sql, config: ServerConfig): Promise<ChamberSnapshot> {
  await ensureSchema(sql);
  const sync = await sharedSync(sql, config);
  const now = Date.now();

  if (!config.contract) {
    return {
      discoveries: [],
      totalDiscoveries: 0,
      nextId: 1,
      challenge: challengeFor({ tokenId: 1 }),
      anchorMotes: OPENING_MOTES,
      lastMintMs: 0,
      minted: 0,
      treasury: TREASURY_ADDRESS,
      ethUsd: 0,
      ethUsdLive: false,
      serverNow: now,
      loop: loopPulse(0),
      contractAddress: null,
      pinned: false,
      chainId: config.chainId,
      lastSyncedBlock: 0,
      syncError: null,
    };
  }

  const [coil] = await sql<{
    next_id: number;
    challenge: string;
    anchor_motes: number;
    last_mint_ms: number;
    minted: number;
    contract_address: string | null;
    last_synced_block: number;
  }>`
    select next_id, challenge, anchor_motes, last_mint_ms, minted,
           contract_address, last_synced_block
    from coil where id = 1
  `;
  const cacheMatches = (coil?.contract_address ?? "").toLowerCase() === config.contract;
  const minted = cacheMatches ? Number(coil?.minted ?? 0) : 0;

  const recentRows = await sql.query<DiscoveryRow>(
    `select ${DISCOVERY_COLUMNS} from discoveries
     where lower(contract_address) = $1
     order by token_id desc limit $2`,
    [config.contract, RECENT_LIMIT],
  );
  const [countRow] = await sql.query<{ n: number }>(
    `select count(*)::int as n from discoveries where lower(contract_address) = $1`,
    [config.contract],
  );

  return {
    discoveries: recentRows
      .map(mapDiscovery)
      .filter((item): item is Discovery => item !== null)
      .reverse(),
    totalDiscoveries: Number(countRow?.n ?? 0),
    nextId: cacheMatches && coil ? Number(coil.next_id) : 1,
    challenge:
      cacheMatches && coil && isBytes32(coil.challenge)
        ? (coil.challenge as Hex)
        : challengeFor({
            tokenId: 1,
            chainId: config.chainId,
            contractAddress: config.contract as Hex,
          }),
    anchorMotes: cacheMatches && coil ? Number(coil.anchor_motes) : OPENING_MOTES,
    lastMintMs: cacheMatches && coil ? Number(coil.last_mint_ms) : 0,
    minted,
    treasury: TREASURY_ADDRESS,
    ethUsd: 0,
    ethUsdLive: false,
    serverNow: now,
    loop: loopPulse(minted),
    contractAddress: config.contract,
    pinned: true,
    chainId: config.chainId,
    lastSyncedBlock: Number(coil?.last_synced_block ?? sync.lastSyncedBlock),
    syncError: sync.error,
  };
}

export const getChamber = createServerFn({ method: "GET" }).handler(
  async (): Promise<ChamberSnapshot> => {
    const sql = await database();
    return readSnapshot(sql, serverConfig());
  },
);

export type DiscoveriesPage = {
  discoveries: Discovery[];
  /** Count matching the filters (not just this page). */
  total: number;
  limit: number;
  offset: number;
  /** Distinct difficulties present for the pinned contract, ascending. */
  difficulties: number[];
};

/** Paginated discoveries for the pinned contract, ascending by token id. */
export const getDiscoveriesPage = createServerFn({ method: "POST" })
  .validator(pageInput)
  .handler(async ({ data }): Promise<DiscoveriesPage> => {
    const sql = await database();
    const config = serverConfig();
    await ensureSchema(sql);
    await sharedSync(sql, config);
    if (!config.contract) {
      return { discoveries: [], total: 0, limit: data.limit, offset: data.offset, difficulties: [] };
    }
    const where = ["lower(contract_address) = $1"];
    const params: unknown[] = [config.contract];
    if (data.generation !== undefined) {
      params.push(data.generation);
      where.push(`generation = $${params.length}`);
    }
    if (data.difficulty !== undefined) {
      params.push(data.difficulty);
      where.push(`difficulty = $${params.length}`);
    }
    if (data.finder !== undefined) {
      params.push(data.finder.toLowerCase());
      where.push(`lower(finder) = $${params.length}`);
    }
    const clause = where.join(" and ");
    const rows = await sql.query<DiscoveryRow>(
      `select ${DISCOVERY_COLUMNS} from discoveries
       where ${clause}
       order by token_id asc limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, data.limit, data.offset],
    );
    const [countRow] = await sql.query<{ n: number }>(
      `select count(*)::int as n from discoveries where ${clause}`,
      params,
    );
    const difficultyRows = await sql.query<{ difficulty: number }>(
      `select distinct difficulty from discoveries
       where lower(contract_address) = $1 order by difficulty asc`,
      [config.contract],
    );
    return {
      discoveries: rows.map(mapDiscovery).filter((item): item is Discovery => item !== null),
      total: Number(countRow?.n ?? 0),
      limit: data.limit,
      offset: data.offset,
      difficulties: difficultyRows.map((row) => Number(row.difficulty)),
    };
  });

export const getDiscovery = createServerFn({ method: "POST" })
  .validator(z.object({ tokenId: z.number().int().min(1).max(MAX_SUPPLY) }))
  .handler(async ({ data }): Promise<{ discovery: Discovery | null }> => {
    const sql = await database();
    const config = serverConfig();
    await ensureSchema(sql);
    await sharedSync(sql, config);
    if (!config.contract) return { discovery: null };
    return { discovery: await readDiscovery(sql, config.contract, data.tokenId) };
  });

// ---------------------------------------------------------------------------
// claimSeal: verify a mint tx against the pinned contract, record chain truth
// ---------------------------------------------------------------------------

export const claimSeal = createServerFn({ method: "POST" })
  .validator(claimInput)
  .handler(
    async ({
      data,
    }): Promise<{ ok: true; discovery: Discovery; chamber: ChamberSnapshot } | ClaimFailure> => {
      const sql = await database();
      const config = serverConfig();
      await ensureSchema(sql);

      const fail = async (
        code: ClaimFailure["code"],
        reason: string,
      ): Promise<ClaimFailure> => ({
        ok: false,
        code,
        reason,
        chamber: await readSnapshot(sql, config),
      });

      if (!config.contract) {
        return fail("invalid", "The collection contract is not pinned yet, so no mint can be verified.");
      }
      const contract = config.contract;

      let finder: Hex;
      let nonce: bigint;
      try {
        finder = normalizeAddress(data.finder.toLowerCase());
        nonce = BigInt(data.nonce);
      } catch {
        return fail("invalid", "The seal could not be read.");
      }

      type ChainTx = { from?: string; to?: string | null; input?: string; value?: string };
      type ChainReceipt = {
        status?: string;
        blockNumber?: string;
        logs?: SealLog[];
      };

      let tx: ChainTx | null = null;
      let receipt: ChainReceipt | null = null;
      let confirmations = 0;
      // Poll briefly for receipt + required confirmations (fast chain).
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          tx = (await rpc(config, "eth_getTransactionByHash", [data.txHash])) as ChainTx | null;
          receipt = (await rpc(config, "eth_getTransactionReceipt", [
            data.txHash,
          ])) as ChainReceipt | null;
          if (tx && receipt?.blockNumber) {
            const latest = hexToNumber(await rpc(config, "eth_blockNumber", []));
            confirmations = latest - hexToNumber(receipt.blockNumber) + 1;
            if (confirmations >= config.confirmations) break;
          }
        } catch {
          // RPC hiccup; keep polling until the budget runs out.
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      if (!tx?.from || tx.input === undefined) {
        return fail("payment", "That transaction is not on Robinhood Chain.");
      }
      if (tx.from.toLowerCase() !== finder) {
        return fail("payment", "That transaction was not sent by this wallet.");
      }
      if ((tx.to ?? "").toLowerCase() !== contract) {
        return fail("payment", "That transaction does not call the pinned collection contract.");
      }
      if (tx.input.toLowerCase() !== mintCalldata(nonce).toLowerCase()) {
        return fail("payment", "That transaction is not the mint for this proof.");
      }
      if (!receipt) {
        return fail("payment", "Robinhood Chain has not confirmed that transaction yet.");
      }
      if (receipt.status !== "0x1") {
        return fail(
          "race",
          "The mint transaction failed on chain. Someone else may have claimed this seal first; the challenge has moved.",
        );
      }
      if (confirmations < config.confirmations) {
        return fail(
          "payment",
          `That transaction has not confirmed deeply enough yet (${confirmations}/${config.confirmations} confirmations). Check again in a moment.`,
        );
      }

      const seal = (receipt.logs ?? [])
        .map((log) => parseSealLog(log, contract))
        .find((item): item is ParsedSeal => item !== null);
      if (!seal || seal.tokenId !== data.tokenId || seal.finder !== finder || seal.nonce !== nonce) {
        return fail("payment", "The transaction did not mint this seal on the pinned contract.");
      }

      // Record from chain event values, then refresh head/log cache.
      await upsertSeals(sql, config, [seal], {
        scanOrigin: data.scanOrigin,
        commitment: data.commitment,
        localAttempts: data.localAttempts,
        elapsedMs: data.elapsedMs,
      });
      lastSync = { ...lastSync, at: 0 };
      const chamber = await readSnapshot(sql, config);
      const discovery =
        (await readDiscovery(sql, contract, seal.tokenId)) ??
        chamber.discoveries.find((item) => item.tokenId === seal.tokenId) ??
        null;
      if (!discovery) {
        return { ok: false, code: "invalid", reason: "The mint confirmed but could not be recorded yet.", chamber };
      }
      return { ok: true, discovery, chamber };
    },
  );

/**
 * Legacy stub: the toll is settled inside the mint transaction by the
 * contract; there is no separate payment to settle. Returns the snapshot.
 */
export const settleToll = createServerFn({ method: "POST" })
  .validator(
    z.object({
      tokenId: z.number().int().min(1).max(MAX_SUPPLY),
      txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    }),
  )
  .handler(async (): Promise<{ ok: true; chamber: ChamberSnapshot }> => {
    const sql = await database();
    return { ok: true, chamber: await readSnapshot(sql, serverConfig()) };
  });

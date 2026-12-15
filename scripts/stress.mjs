#!/usr/bin/env node
/**
 * Ouroboros stress / scale measurements (internal, no deployment, no keys).
 *
 * Run:  HARDHAT_CONFIG=hardhat.config.cjs node --experimental-strip-types scripts/stress.mjs
 * (Hardhat compile first: npx hardhat compile --config hardhat.config.cjs)
 *
 * Measures:
 *  1. Solver throughput using the real protocol.ts searchRange (single thread)
 *     + expected / p95 search times at 16/19/20 bits, and ideal 4-worker scaling.
 *  2. Contract gas at scale on the 1-bit test harness: 500 mints (early/late),
 *     tokenURI covered vs revealed-at-mint-out, loopOf, and a 100-proposal
 *     loop (propose/accept/vote/tally-advance/release gas).
 *  3. Server DB: 10,000 discovery rows in PGlite with the real migrations,
 *     paginated page queries exactly as chamber.getDiscoveriesPage issues them.
 *  4. Chamber sync chunk math (2,000-block chunks, 50/sync cap).
 */
import { readFile, readdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { challengeFor, searchRange } from "../src/lib/ouroboros/protocol.ts";

const out = {};
const fmt = (n) => Math.round(n).toLocaleString("en-US");

// ---------------------------------------------------------------- 1. solver
{
  const challenge = challengeFor({ tokenId: 1 });
  // Warm-up, then fixed-work throughput at impossible difficulty (64 bits).
  searchRange({ challenge, tokenId: 1, generation: 1, difficulty: 64, origin: 0, stride: 1, maxAttempts: 20_000 });
  const TRIES = 300_000;
  const t0 = performance.now();
  const r = searchRange({ challenge, tokenId: 1, generation: 1, difficulty: 64, origin: 1_000_000, stride: 1, maxAttempts: TRIES });
  const secs = (performance.now() - t0) / 1000;
  const rate = r.tried / secs;

  // Real 16-bit searches from varied origins: distribution sanity check.
  const runs = [];
  for (let i = 0; i < 8; i++) {
    const s = performance.now();
    const hit = searchRange({
      challenge, tokenId: 1, generation: 1, difficulty: 16,
      origin: i * 10_000_003, stride: 1, maxAttempts: 5_000_000,
    });
    runs.push({ tries: hit.tried, secs: (performance.now() - s) / 1000 });
  }

  const rows = [16, 19, 20].map((bits) => {
    const meanTries = 2 ** bits;
    const p95Tries = Math.log(0.05) / Math.log(1 - 2 ** -bits); // geometric p95
    return {
      bits,
      meanTries,
      meanSecs1Thread: meanTries / rate,
      p95Secs1Thread: p95Tries / rate,
      meanSecs4Workers: meanTries / (rate * 4),
      p95Secs4Workers: p95Tries / (rate * 4),
    };
  });
  out.solver = { triesPerSecSingleThread: rate, fixedWorkTries: TRIES, runs16bit: runs, rows };
  console.log(`\n== SOLVER (Node ${process.version}, single thread, real protocol.ts) ==`);
  console.log(`throughput: ${fmt(rate)} tries/sec (${fmt(TRIES)} tries in ${secs.toFixed(2)}s)`);
  console.log(`16-bit real searches (tries): ${runs.map((x) => fmt(x.tries)).join(", ")}`);
  for (const row of rows) {
    console.log(
      `${row.bits} bits: mean ${fmt(row.meanTries)} tries = ${row.meanSecs1Thread.toFixed(1)}s 1-thread / ${row.meanSecs4Workers.toFixed(1)}s 4-workers; ` +
      `p95 ${row.p95Secs1Thread.toFixed(1)}s / ${row.p95Secs4Workers.toFixed(1)}s`,
    );
  }
}

// ------------------------------------------------------- 2. contract at scale
function hexToBytesC(hex) {
  const raw = hex.slice(2);
  const b = new Uint8Array(raw.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
  return b;
}
function bytesToHexC(bytes) {
  return "0x" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function writeU16(buf, off, n) { buf[off] = (n >>> 8) & 0xff; buf[off + 1] = n & 0xff; }
function writeU64(buf, off, n) {
  let x = BigInt(n);
  for (let i = 7; i >= 0; i--) { buf[off + i] = Number(x & 0xffn); x >>= 8n; }
}
function writeU256(buf, off, n) {
  let x = BigInt(n);
  for (let i = 31; i >= 0; i--) { buf[off + i] = Number(x & 0xffn); x >>= 8n; }
}
function leadingZeros(bytes) {
  let n = 0;
  for (const v of bytes) {
    if (v === 0) { n += 8; continue; }
    return n + (Math.clz32(v) - 24);
  }
  return n;
}
const genOf = (id) => Math.floor((id - 1) / 2000) + 1;
function search1(challengeHex, tokenId) {
  const challenge = hexToBytesC(challengeHex);
  for (let nonce = 0; ; nonce++) {
    const embryoPre = new Uint8Array(75);
    embryoPre[0] = 0x02; embryoPre.set(challenge, 1);
    writeU256(embryoPre, 33, tokenId); writeU16(embryoPre, 65, genOf(tokenId)); writeU64(embryoPre, 67, nonce);
    const embryo = keccak_256(embryoPre);
    const dnaPre = new Uint8Array(97);
    dnaPre[0] = 0x03; dnaPre.set(embryo, 1); dnaPre.set(challenge, 33); writeU256(dnaPre, 65, tokenId);
    const dna = keccak_256(dnaPre);
    const echoPre = new Uint8Array(97);
    echoPre[0] = 0x04; echoPre.set(dna, 1); echoPre.set(embryo, 33); echoPre.set(challenge, 65);
    if (leadingZeros(keccak_256(echoPre)) >= 1) return { nonce, dna: bytesToHexC(dna) };
  }
}
function nextChallenge(dnaHex, nonce, tokenId) {
  const pre = new Uint8Array(45);
  pre[0] = 0x01; pre.set(hexToBytesC(dnaHex), 1);
  writeU64(pre, 33, nonce); writeU16(pre, 41, tokenId); writeU16(pre, 43, genOf(tokenId));
  return bytesToHexC(keccak_256(pre));
}

{
  const { network } = await import("hardhat");
  const conn = await network.create();
  const ethers = conn.ethers;
  const provider = conn.provider;
  const signers = await ethers.getSigners();
  const feed = await (await ethers.getContractFactory("MockPriceFeed")).deploy(8, 2000n * 10n ** 8n);
  const contract = await (await ethers.getContractFactory("OuroborosTestHarness"))
    .deploy(await signers[19].getAddress(), await feed.getAddress());
  const deployReceipt = await contract.deploymentTransaction().wait();

  // Mint a full loop (500) at 1 bit, $2000 feed — same fast path as tests.
  const gasById = new Map();
  let totalGas = 0n;
  const t0 = performance.now();
  let [nextId, challenge] = await contract.head();
  let id = Number(nextId);
  for (let i = 0; i < 500; i++, id++) {
    const found = search1(challenge, id);
    const cents = BigInt(Math.floor((id - 1) / 20));
    const requiredWei = cents === 0n ? 0n
      : (cents * 10n ** 26n + 100n * 2000n * 10n ** 8n - 1n) / (100n * 2000n * 10n ** 8n);
    const tx = await contract.connect(signers[i % signers.length]).mint(found.nonce, { value: requiredWei });
    const receipt = await tx.wait();
    gasById.set(id, Number(receipt.gasUsed));
    totalGas += receipt.gasUsed;
    challenge = nextChallenge(found.dna, found.nonce, id);
  }
  const mintSecs = (performance.now() - t0) / 1000;
  const gasVals = [...gasById.values()];
  const pick = (n) => gasById.get(n);
  const loop1 = await contract.loopOf(1);

  // View-call gas: tokenURI covered now, revealed after harness setMinted(10000).
  const uriCoveredGas = Number(await contract.tokenURI.estimateGas(1));
  const uriCoveredLen = (await contract.tokenURI(1)).length;
  const loopOfGas = Number(await contract.loopOf.estimateGas(1));
  await (await contract.setMinted(10_000)).wait();
  const uriRevealedGas = Number(await contract.tokenURI.estimateGas(1));
  const uriRevealedLen = (await contract.tokenURI(1)).length;
  const revealed = await contract.revealed();
  await (await contract.setMinted(500)).wait();

  out.contract = {
    deployGas: Number(deployReceipt.gasUsed),
    mint500: {
      wallSecs: mintSecs,
      gasSeal1: pick(1), gasSeal20: pick(20), gasSeal21FirstPaid: pick(21),
      gasSeal100: pick(100), gasSeal499: pick(499), gasSeal500LoopOpens: pick(500),
      gasMin: Math.min(...gasVals), gasMax: Math.max(...gasVals),
      gasAvg: Number(totalGas) / 500,
    },
    loop1BalanceWei: loop1[0].toString(),
    loop1EligibleWei: loop1[1].toString(),
    tokenURI: { coveredGas: uriCoveredGas, coveredChars: uriCoveredLen, revealedGas: uriRevealedGas, revealedChars: uriRevealedLen, revealedFlagAt10000: revealed },
    loopOfGas,
  };
  console.log(`\n== CONTRACT (Hardhat harness, 1-bit wick, $2000 mock feed) ==`);
  console.log(`deploy gas: ${fmt(out.contract.deployGas)}`);
  console.log(`500 mints in ${mintSecs.toFixed(1)}s; gas seal1=${fmt(pick(1))} seal20=${fmt(pick(20))} seal21(first paid)=${fmt(pick(21))} seal100=${fmt(pick(100))} seal499=${fmt(pick(499))} seal500(loop opens)=${fmt(pick(500))}`);
  console.log(`mint gas min=${fmt(Math.min(...gasVals))} max=${fmt(Math.max(...gasVals))} avg=${fmt(Number(totalGas) / 500)}`);
  console.log(`loop1 balance=${loop1[0]} wei eligible=${loop1[1]} wei`);
  console.log(`tokenURI covered: ${fmt(uriCoveredGas)} gas, ${fmt(uriCoveredLen)} chars; revealed@10000: ${fmt(uriRevealedGas)} gas, ${fmt(uriRevealedLen)} chars; revealed()=${revealed}`);
  console.log(`loopOf view gas: ${fmt(loopOfGas)}`);

  // 100-proposal loop: fresh harness, seeded loop 1, 100 funded proposers.
  const c2 = await (await ethers.getContractFactory("OuroborosTestHarness"))
    .deploy(await signers[19].getAddress(), await feed.getAddress());
  const DAY = 24 * 60 * 60;
  const block = await provider.request({ method: "eth_getBlockByNumber", params: ["latest", false] });
  const openedAt = Number(BigInt(block.timestamp));
  const ETH = 10n ** 18n;
  await (await c2.deposit({ value: ETH })).wait();
  const N = 100;
  const wallets = Array.from({ length: N }, () => ethers.Wallet.createRandom().connect(ethers.provider));
  const weight = ETH / BigInt(N);
  await (await c2.seedLoop(1, ETH, weight * BigInt(N), openedAt, 1)).wait();
  const recipient = signers[18];
  const recipientAddr = await recipient.getAddress();
  const t1 = performance.now();
  let proposeGas = [], acceptGas = [], voteGas = [];
  for (const w of wallets) {
    await (await signers[0].sendTransaction({ to: w.address, value: ETH / 10n })).wait();
    await (await c2.setWeight(1, w.address, weight)).wait();
  }
  for (let i = 0; i < N; i++) {
    const tx = await c2.connect(wallets[i]).propose(1, recipientAddr, 3, `Proposal ${i + 1}`, "Fund a worthy recipient", "");
    proposeGas.push(Number((await tx.wait()).gasUsed));
  }
  for (let i = 1; i <= N; i++) {
    const tx = await c2.connect(recipient).acceptProposal(1, i);
    acceptGas.push(Number((await tx.wait()).gasUsed));
  }
  await provider.request({ method: "evm_increaseTime", params: [3 * DAY + 60] });
  await provider.request({ method: "evm_mine", params: [] });
  for (let i = 0; i < N; i++) {
    // 60 vote proposal 1, 20 abstain (0), 20 spread — quorum + plurality.
    const choice = i < 60 ? 1 : i < 80 ? 0 : (i % 20) + 2;
    const tx = await c2.connect(wallets[i]).vote(1, choice);
    voteGas.push(Number((await tx.wait()).gasUsed));
  }
  await provider.request({ method: "evm_increaseTime", params: [5 * DAY] });
  await provider.request({ method: "evm_mine", params: [] });
  const tallyTx = await c2.advance(1);
  const tallyGas = Number((await tallyTx.wait()).gasUsed);
  const loopAfter = await c2.loopOf(1);
  await provider.request({ method: "evm_increaseTime", params: [2 * DAY + 60] });
  await provider.request({ method: "evm_mine", params: [] });
  const releaseTx = await c2.releaseLoop(1);
  const releaseGas = Number((await releaseTx.wait()).gasUsed);
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  out.proposals100 = {
    wallSecs: (performance.now() - t1) / 1000,
    proposeGasAvg: avg(proposeGas), proposeGasMax: Math.max(...proposeGas),
    acceptGasAvg: avg(acceptGas),
    voteGasAvg: avg(voteGas), voteGasMax: Math.max(...voteGas),
    tallyAdvanceGas: tallyGas, releaseGas,
    winnerId: Number(loopAfter[7]), phaseAfterTally: Number(loopAfter[9]),
    participatingWei: loopAfter[3].toString(),
  };
  console.log(`\n== 100-PROPOSAL LOOP ==`);
  console.log(`propose avg=${fmt(avg(proposeGas))} max=${fmt(Math.max(...proposeGas))}; accept avg=${fmt(avg(acceptGas))}; vote avg=${fmt(avg(voteGas))} max=${fmt(Math.max(...voteGas))}`);
  console.log(`tally advance(100 proposals, 100 voters)=${fmt(tallyGas)} gas; release=${fmt(releaseGas)} gas; winnerId=${Number(loopAfter[7])} phase=${Number(loopAfter[9])} (3=timelock)`);
  console.log(`wall time for 100 fund+weight+propose+accept+vote+tally+release: ${out.proposals100.wallSecs.toFixed(1)}s (local Hardhat, sequential txs)`);
}

// ------------------------------------------------------------- 3. DB at 10k
{
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  await pg.waitReady;
  const files = (await readdir("migrations")).filter((n) => n.endsWith(".sql")).sort();
  for (const name of files) await pg.exec(await readFile(`migrations/${name}`, "utf8"));
  const contractAddr = "0x" + "ab".repeat(20);
  const t0 = performance.now();
  // Bulk-seed 10,000 rows shaped like chamber's upserts (unique dna per row).
  await pg.query(
    `insert into discoveries (
       token_id, generation, difficulty, nonce, scan_origin, embryo, dna, echo,
       challenge, extra_zeros, local_attempts, elapsed_ms, commitment, finder,
       claimed_at_ms, toll_cents, toll_wei, eth_usd, toll_status, tx_hash,
       contract_address, block_number)
     select g, (g-1)/2000+1, 16, g::text, '0',
       '0x'||lpad(to_hex(g),64,'0'), '0x'||lpad(to_hex(g+100000),64,'0'),
       '0x'||lpad(to_hex(g+200000),64,'0'), '0x'||lpad(to_hex(g+300000),64,'0'),
       0, 65536, 1000, '0x'||lpad(to_hex(g+400000),64,'0'),
       '0x'||lpad(to_hex(g % 500),40,'0'), 1797000000000+g,
       g/20, '1000000000000', '0', 'paid', '0x'||lpad(to_hex(g+500000),64,'0'),
       $1, 1000000+g
     from generate_series(1,10000) g`,
    [contractAddr],
  );
  const seedSecs = (performance.now() - t0) / 1000;

  const pageQuery = async (limit, offset) => {
    const s = performance.now();
    const rows = await pg.query(
      `select * from discoveries where lower(contract_address) = $1
       order by token_id asc limit $2 offset $3`,
      [contractAddr, limit, offset],
    );
    const count = await pg.query(
      `select count(*)::int as n from discoveries where lower(contract_address) = $1`,
      [contractAddr],
    );
    return { ms: performance.now() - s, rows: rows.rows.length, total: count.rows[0].n };
  };
  const pages = {
    first100: await pageQuery(100, 0),
    middle100: await pageQuery(100, 5000),
    last100: await pageQuery(100, 9900),
    max500: await pageQuery(500, 9500),
    snapshotRecent50: await pageQuery(50, 9950),
  };
  // Collection UI loads filtered set client-side: full 10k fetch cost.
  const sFull = performance.now();
  const full = await pg.query(
    `select token_id, generation, difficulty, finder from discoveries
     where lower(contract_address) = $1 order by token_id asc`,
    [contractAddr],
  );
  const fullMs = performance.now() - sFull;
  const fullBytes = Buffer.byteLength(JSON.stringify(full.rows));
  out.db = { seedSecs, pages, fullFetchMs: fullMs, fullFetchRows: full.rows.length, fullFetchJsonBytes: fullBytes };
  console.log(`\n== DB (PGlite WASM, real migrations, 10,000 discoveries) ==`);
  console.log(`seed 10,000 rows: ${seedSecs.toFixed(2)}s`);
  for (const [k, v] of Object.entries(pages)) {
    console.log(`${k}: ${v.ms.toFixed(1)}ms (${v.rows} rows, total=${v.total})`);
  }
  console.log(`full 10k slim fetch: ${fullMs.toFixed(1)}ms, JSON ${(fullBytes / 1024).toFixed(0)} KiB`);
  await pg.close();
}

// ------------------------------------------------- 4. chamber sync chunk math
{
  const LOG_CHUNK_BLOCKS = 2_000;
  const MAX_CHUNKS_PER_SYNC = 50;
  const blocksPerSync = LOG_CHUNK_BLOCKS * MAX_CHUNKS_PER_SYNC;
  // Robinhood ~100-200ms blocks => 432k-864k blocks/day; a from-scratch
  // backfill only matters if DEPLOY_BLOCK is unset/wrong.
  out.sync = { LOG_CHUNK_BLOCKS, MAX_CHUNKS_PER_SYNC, blocksPerSync };
  console.log(`\n== CHAMBER SYNC ==`);
  console.log(`chunk=${fmt(LOG_CHUNK_BLOCKS)} blocks, max ${MAX_CHUNKS_PER_SYNC} chunks/sync = ${fmt(blocksPerSync)} blocks per sync call`);
  console.log(`at ~5 blocks/sec (200ms) one sync covers ~${(blocksPerSync / 5 / 3600).toFixed(1)}h of chain; steady-state each sync is 1 chunk (only new blocks since cursor)`);
  console.log(`worst-case mint density: 10,000 SealMinted logs total, ever — bounded and small`);
}

console.log(`\nJSON_SUMMARY ${JSON.stringify(out)}`);

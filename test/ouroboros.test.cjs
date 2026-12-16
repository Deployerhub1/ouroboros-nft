const { test } = require("node:test");
const assert = require("node:assert/strict");
const { keccak_256 } = require("@noble/hashes/sha3.js");

const DAY = 24 * 60 * 60;
const ETH = 10n ** 18n;

// ------------------------------------------------------------ proof search
function hexToBytes(hex) {
  const raw = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(raw.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function bytesToHex(bytes) {
  return "0x" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function writeU16(buf, off, n) {
  buf[off] = (n >>> 8) & 0xff;
  buf[off + 1] = n & 0xff;
}
function writeU64(buf, off, n) {
  let x = BigInt(n);
  for (let i = 7; i >= 0; i--) {
    buf[off + i] = Number(x & 0xffn);
    x >>= 8n;
  }
}
function writeU256(buf, off, n) {
  let x = BigInt(n);
  for (let i = 31; i >= 0; i--) {
    buf[off + i] = Number(x & 0xffn);
    x >>= 8n;
  }
}
function leadingZeros(bytes) {
  let n = 0;
  for (const v of bytes) {
    if (v === 0) {
      n += 8;
      continue;
    }
    return n + (Math.clz32(v) - 24);
  }
  return n;
}
function derive(challengeHex, tokenId, generation, nonce) {
  const challenge = hexToBytes(challengeHex);
  const embryoPre = new Uint8Array(75);
  embryoPre[0] = 0x02;
  embryoPre.set(challenge, 1);
  writeU256(embryoPre, 33, tokenId);
  writeU16(embryoPre, 65, generation);
  writeU64(embryoPre, 67, nonce);
  const embryo = keccak_256(embryoPre);
  const dnaPre = new Uint8Array(97);
  dnaPre[0] = 0x03;
  dnaPre.set(embryo, 1);
  dnaPre.set(challenge, 33);
  writeU256(dnaPre, 65, tokenId);
  const dna = keccak_256(dnaPre);
  const echoPre = new Uint8Array(97);
  echoPre[0] = 0x04;
  echoPre.set(dna, 1);
  echoPre.set(embryo, 33);
  echoPre.set(challenge, 65);
  const echo = keccak_256(echoPre);
  return { dna: bytesToHex(dna), echo: bytesToHex(echo), zeros: leadingZeros(echo) };
}
function generationOf(id) {
  return Math.floor((id - 1) / 2000) + 1;
}
function search(challengeHex, tokenId, bits) {
  for (let nonce = 0; ; nonce++) {
    const r = derive(challengeHex, tokenId, generationOf(tokenId), nonce);
    if (r.zeros >= bits) return { nonce, ...r };
  }
}
function nextChallenge(dnaHex, nonce, tokenId) {
  const pre = new Uint8Array(45);
  pre[0] = 0x01;
  pre.set(hexToBytes(dnaHex), 1);
  writeU64(pre, 33, nonce);
  writeU16(pre, 41, tokenId);
  writeU16(pre, 43, generationOf(tokenId));
  return bytesToHex(keccak_256(pre));
}

// ------------------------------------------------------------ harness
async function deploy({ harness = true, treasuryMock = false, answer = 2000n * 10n ** 8n, decimals = 8 } = {}) {
  const { network } = await import("hardhat");
  const conn = await network.create();
  const ethers = conn.ethers;
  const signers = await ethers.getSigners();
  const feed = await (await ethers.getContractFactory("MockPriceFeed")).deploy(decimals, answer);
  let mock = null;
  let treasuryAddr = await signers[19].getAddress();
  if (treasuryMock) {
    mock = await (await ethers.getContractFactory("RejectingReceiver")).deploy();
    treasuryAddr = await mock.getAddress();
  }
  const factory = await ethers.getContractFactory(harness ? "OuroborosTestHarness" : "Ouroboros");
  const contract = await factory.deploy(treasuryAddr, await feed.getAddress());
  return { conn, ethers, provider: conn.provider, signers, feed, contract, treasuryAddr, mock };
}

async function now(provider) {
  const block = await provider.request({ method: "eth_getBlockByNumber", params: ["latest", false] });
  return Number(BigInt(block.timestamp));
}
async function increaseTime(provider, seconds) {
  await provider.request({ method: "evm_increaseTime", params: [seconds] });
  await provider.request({ method: "evm_mine", params: [] });
}
async function expectRevert(promise, name) {
  try {
    const tx = await promise;
    if (tx && typeof tx.wait === "function") await tx.wait();
  } catch (err) {
    const text = `${err.message ?? ""} ${err.data ?? ""} ${err.info?.error?.data ?? ""}`;
    assert.ok(text.includes(name), `expected revert ${name}, got: ${text.slice(0, 400)}`);
    return;
  }
  assert.fail(`expected revert ${name}, but call succeeded`);
}

async function mintNext(contract, signer, valueOverride) {
  const [nextId, challenge] = await contract.head();
  const [, requiredWei, , bits] = await contract.quoteToll();
  const found = search(challenge, Number(nextId), Number(bits));
  const tx = await contract
    .connect(signer)
    .mint(found.nonce, { value: valueOverride ?? requiredWei });
  const receipt = await tx.wait();
  return { ...found, tokenId: Number(nextId), receipt, requiredWei };
}

/// Fast path for minting a whole loop on the 1-bit harness: tracks the
/// challenge locally, price feed is $2000 with 8 decimals.
async function mintMany(contract, signers, count) {
  const [startId, startChallenge] = await contract.head();
  let challenge = startChallenge;
  let id = Number(startId);
  for (let i = 0; i < count; i++, id++) {
    const found = search(challenge, id, 1);
    const minted = id - 1;
    const cents = BigInt(Math.floor(minted / 20));
    const requiredWei = cents === 0n ? 0n : (cents * 10n ** 26n + 100n * 2000n * 10n ** 8n - 1n) / (100n * 2000n * 10n ** 8n);
    const signer = signers[i % signers.length];
    const tx = await contract.connect(signer).mint(found.nonce, { value: requiredWei });
    await tx.wait();
    challenge = nextChallenge(found.dna, found.nonce, id);
  }
}

function loopField(loop, index) {
  return loop[index];
}
const L = { balance: 0, eligible: 1, payout: 2, participating: 3, deadline: 4, proposalCount: 5, voterCount: 6, winnerId: 7, round: 8, phase: 9, winner: 10, claimablePending: 14 };

async function seedLoopWithWeights(ctx, { loopId = 1, balance = ETH, weights, openedAt, phase = 1 }) {
  const { contract, signers } = ctx;
  await contract.deposit({ value: balance });
  const eligible = weights.reduce((a, b) => a + b, 0n);
  await contract.seedLoop(loopId, balance, eligible, openedAt, phase);
  for (let i = 0; i < weights.length; i++) {
    await contract.setWeight(loopId, await signers[i].getAddress(), weights[i]);
  }
  return eligible;
}
async function proposeAndAccept(contract, proposer, recipientSigner, loopId = 1, title = "Fund it") {
  const recipient = await recipientSigner.getAddress();
  await contract.connect(proposer).propose(loopId, recipient, 3, title, "A worthy recipient", "");
  const count = Number(loopField(await contract.loopOf(loopId), L.proposalCount));
  await contract.connect(recipientSigner).acceptProposal(loopId, count);
  return count;
}

// ------------------------------------------------------------ proof / mint
test("genesis challenge, production 16-bit mint, challenge moves", async () => {
  const { contract, signers } = await deploy({ harness: false });
  const genesisSeed = keccak_256(new TextEncoder().encode("OUROBOROS/v1/genesis"));
  // M-3: genesis is domain-separated by chainId + contract address.
  const pre = new Uint8Array(117);
  pre[0] = 0x01;
  writeU256(pre, 1, 31337n); // hardhat chain id
  pre.set(hexToBytes(await contract.getAddress()), 33);
  pre.set(genesisSeed, 53);
  writeU256(pre, 85, 1n);
  const expected = bytesToHex(keccak_256(pre));
  const [nextId, challenge, anchor, lastMintAt, minted] = await contract.head();
  assert.equal(Number(nextId), 1);
  assert.equal(challenge, expected);
  assert.equal(Number(anchor), 128);
  assert.equal(Number(lastMintAt), 0);
  assert.equal(Number(minted), 0);
  const [, , motes, bits] = await contract.quoteToll();
  assert.equal(Number(motes), 128);
  assert.equal(Number(bits), 16);

  // invalid proof reverts
  let bad = 0;
  while (derive(challenge, 1, 1, bad).zeros >= 16) bad++;
  await expectRevert(contract.connect(signers[0]).mint(bad), "InvalidProof");

  const found = await mintNext(contract, signers[0]);
  assert.equal(await contract.ownerOf(1), await signers[0].getAddress());
  assert.equal(await contract.discovererOf(1), await signers[0].getAddress());
  assert.equal(await contract.dnaOf(1), found.dna);
  assert.equal(Number(await contract.difficultyOf(1)), 16);
  const [, challenge2, anchor2] = await contract.head();
  assert.equal(challenge2, nextChallenge(found.dna, found.nonce, 1));
  const extra = found.zeros - 16;
  const damp = Math.min(4, extra);
  assert.equal(Number(anchor2), Math.max(120, 128 + 5 - damp));
});

test("constructor rejects zero addresses; plain ETH refused", async () => {
  const { ethers, signers, feed, contract } = await deploy();
  const factory = await ethers.getContractFactory("Ouroboros");
  const zero = "0x0000000000000000000000000000000000000000";
  await expectRevert(factory.deploy(zero, await feed.getAddress()), "ZeroAddress");
  await expectRevert(factory.deploy(await signers[0].getAddress(), zero), "ZeroAddress");
  // treasury == priceFeed would trap the 60% share in the feed contract
  await expectRevert(
    factory.deploy(await feed.getAddress(), await feed.getAddress()),
    "ZeroAddress",
  );
  await expectRevert(
    signers[0].sendTransaction({ to: await contract.getAddress(), value: 1n }),
    "DirectPayment",
  );
});

test("free seals: value enforced, zero weight, feed not read", async () => {
  const { contract, signers, feed, provider } = await deploy();
  await feed.setUpdatedAt((await now(provider)) - 100 * DAY); // stale feed
  const [nextId, challenge] = await contract.head();
  const found = search(challenge, Number(nextId), 1);
  await expectRevert(contract.connect(signers[0]).mint(found.nonce, { value: 1n }), "FreeSealNoValue");
  await mintNext(contract, signers[0], 0n); // succeeds despite stale feed
  assert.equal(await contract.weightOf(1, await signers[0].getAddress()), 0n);
  const loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.eligible), 0n);
  assert.equal(loopField(loop, L.balance), 0n);
});

test("tollCents table and quote conversion", async () => {
  const { contract } = await deploy();
  assert.equal(await contract.tollCents(0, 128), 0n);
  assert.equal(await contract.tollCents(19, 160), 0n);
  assert.equal(await contract.tollCents(20, 128), 1n);
  assert.equal(await contract.tollCents(40, 160), 3n); // round(2.5) = 3
  assert.equal(await contract.tollCents(40, 128), 2n);
  assert.equal(await contract.tollCents(9999, 128), 499n);
  assert.equal(await contract.tollCents(9980, 160), 624n);
  await contract.setMinted(40);
  const [cents, requiredWei, motes, bits] = await contract.quoteToll();
  assert.equal(cents, 2n); // harness motes = 8, ash wins
  assert.equal(motes, 8n);
  assert.equal(bits, 1n);
  // 2 cents at $2000/ETH = $0.02 / 2000 = 1e13 wei
  assert.equal(requiredWei, 10n ** 13n);
});

test("paid mint: exact split, weight, treasury paid", async () => {
  const { contract, signers, provider, treasuryAddr } = await deploy();
  await contract.setMinted(20);
  const before = await provider.request({ method: "eth_getBalance", params: [treasuryAddr, "latest"] });
  const { requiredWei, tokenId } = await mintNext(contract, signers[0]);
  assert.equal(requiredWei, 5n * 10n ** 12n); // 1 cent at $2000
  const loopWei = (requiredWei * 4000n) / 10000n;
  const devWei = requiredWei - loopWei;
  assert.equal(await contract.weightOf(1, await signers[0].getAddress()), loopWei);
  const loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.balance), loopWei);
  assert.equal(loopField(loop, L.eligible), loopWei);
  assert.equal(await contract.loopVault(), loopWei);
  const after = await provider.request({ method: "eth_getBalance", params: [treasuryAddr, "latest"] });
  assert.equal(BigInt(after) - BigInt(before), devWei);
  assert.equal(tokenId, 21);
});

test("paid mint: underpay and over-tolerance revert; excess refunded, weight capped", async () => {
  const { contract, signers } = await deploy();
  await contract.setMinted(20);
  const [, requiredWei] = await contract.quoteToll();
  const [nextId, challenge] = await contract.head();
  const found = search(challenge, Number(nextId), 1);
  await expectRevert(
    contract.connect(signers[0]).mint(found.nonce, { value: requiredWei - 1n }),
    "TollRequired",
  );
  const maxWei = requiredWei + requiredWei / 20n + 1000n;
  await expectRevert(
    contract.connect(signers[0]).mint(found.nonce, { value: maxWei + 1n }),
    "TollTooHigh",
  );
  const excess = 1000n;
  const tx = await contract.connect(signers[0]).mint(found.nonce, { value: requiredWei + excess });
  const receipt = await tx.wait();
  const refunded = receipt.logs
    .map((log) => {
      try {
        return contract.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((e) => e && e.name === "TollRefunded");
  assert.ok(refunded, "TollRefunded emitted");
  assert.equal(refunded.args.amount, excess);
  // weight is 40% of required only, not of what was sent
  assert.equal(
    await contract.weightOf(1, await signers[0].getAddress()),
    (requiredWei * 4000n) / 10000n,
  );
});

test("split dust stays with treasury share", async () => {
  const { contract, signers } = await deploy({ answer: 300000n, decimals: 0 });
  await contract.setMinted(20);
  const [, requiredWei] = await contract.quoteToll();
  // ceil(1e18 / (100*300000))
  assert.equal(requiredWei, 33333333334n);
  await mintNext(contract, signers[0]);
  const loopWei = (requiredWei * 4000n) / 10000n;
  assert.equal(await contract.weightOf(1, await signers[0].getAddress()), loopWei);
  assert.equal(loopWei + (requiredWei - loopWei), requiredWei);
});

test("stale / bad price feed blocks paid mint and quote", async () => {
  const { contract, signers, feed, provider } = await deploy();
  await contract.setMinted(20);
  await feed.setUpdatedAt((await now(provider)) - 26 * 60 * 60);
  await expectRevert(contract.quoteToll(), "StalePrice");
  const [nextId, challenge] = await contract.head();
  const found = search(challenge, Number(nextId), 1);
  await expectRevert(contract.connect(signers[0]).mint(found.nonce, { value: ETH }), "StalePrice");
  await feed.setAnswer(0n);
  await expectRevert(contract.quoteToll(), "BadPrice");
  await feed.setAnswer(-5n);
  await expectRevert(contract.quoteToll(), "BadPrice");
  await feed.setAnswer(2000n * 10n ** 8n);
  await feed.setRound(10, 9);
  await expectRevert(contract.quoteToll(), "StalePrice");
});

test("wick cooling, hearth, relaxed floor via quote", async () => {
  const { contract, provider } = await deploy();
  await contract.setLowDifficulty(false);
  const t = await now(provider);
  await contract.setAnchor(160, t);
  let [, , motes, bits] = await contract.quoteToll();
  assert.equal(motes, 160n);
  assert.equal(bits, 20n);
  await contract.setAnchor(160, t - 80); // 10 motes of cooling
  [, , motes] = await contract.quoteToll();
  assert.equal(motes, 150n);
  await contract.setAnchor(160, t - 100000); // long quiet: bedrock floor
  [, , motes, bits] = await contract.quoteToll();
  assert.equal(motes, 112n);
  assert.equal(bits, 14n);
  // chapter 2 hearth 128, sunk by 10 after long quiet -> 118
  await contract.setMinted(2000);
  await contract.setAnchor(112, t - 100000);
  [, , motes] = await contract.quoteToll();
  assert.equal(motes, 118n);
});

test("ERC-721 surface, discoverer survives transfer, weight unmoved", async () => {
  const { contract, signers } = await deploy();
  await contract.setMinted(20);
  await mintNext(contract, signers[0]); // seal 21, paid
  const [a, b, c, d] = signers;
  assert.equal(await contract.supportsInterface("0x80ac58cd"), true);
  assert.equal(await contract.supportsInterface("0x5b5e139f"), true);
  assert.equal(await contract.balanceOf(await a.getAddress()), 1n);
  await contract.connect(a).approve(await b.getAddress(), 21);
  assert.equal(await contract.getApproved(21), await b.getAddress());
  await contract.connect(b).transferFrom(await a.getAddress(), await c.getAddress(), 21);
  assert.equal(await contract.ownerOf(21), await c.getAddress());
  assert.equal(await contract.discovererOf(21), await a.getAddress());
  assert.ok((await contract.weightOf(1, await a.getAddress())) > 0n);
  assert.equal(await contract.weightOf(1, await c.getAddress()), 0n);
  await contract.connect(c).setApprovalForAll(await d.getAddress(), true);
  assert.equal(await contract.isApprovedForAll(await c.getAddress(), await d.getAddress()), true);
  await contract
    .connect(d)
    ["safeTransferFrom(address,address,uint256)"](await c.getAddress(), await b.getAddress(), 21);
  assert.equal(await contract.ownerOf(21), await b.getAddress());
});

test("tokenURI covered until mint-out at 10,000, then revealed for all", async () => {
  const { contract, signers } = await deploy();
  const decode = (uri) => JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
  const attrsOf = (meta) => Object.fromEntries(meta.attributes.map((x) => [x.trait_type, x.value]));

  await mintNext(contract, signers[0], 0n); // seal 1
  assert.equal(await contract.revealed(), false);
  let meta = decode(await contract.tokenURI(1));
  assert.equal(meta.name, "Ouroboros #1");
  let attrs = attrsOf(meta);
  assert.equal(attrs.Revealed, "No");
  assert.equal(attrs.Chapter, "1");
  assert.ok(attrs.Difficulty.endsWith("bits"));
  assert.equal(attrs.Background, undefined);
  assert.equal(attrs.Discoverer, undefined);
  assert.ok(meta.description.includes("covered until all 10,000 seals have minted"));
  assert.ok(meta.description.includes("Holding a seal pays nothing"));
  assert.ok(!meta.description.toLowerCase().includes("dna is public"));

  // Jump to 9,998 minted (harness seeding), then really mint 9,999 and 10,000.
  await contract.setMinted(9998);
  await mintNext(contract, signers[1]); // seal 9,999
  assert.equal(await contract.revealed(), false);
  attrs = attrsOf(decode(await contract.tokenURI(9999)));
  assert.equal(attrs.Revealed, "No");
  assert.equal(attrs.Background, undefined);
  attrs = attrsOf(decode(await contract.tokenURI(1)));
  assert.equal(attrs.Revealed, "No");

  await mintNext(contract, signers[2]); // seal 10,000: mint-out
  assert.equal(await contract.revealed(), true);
  for (const id of [1, 9999, 10000]) {
    meta = decode(await contract.tokenURI(id));
    attrs = attrsOf(meta);
    assert.equal(attrs.Revealed, "Yes", `seal ${id} revealed`);
    assert.ok(attrs.Background);
    assert.ok(attrs.Mutation);
    assert.ok(attrs.Discoverer);
    assert.ok(!meta.description.toLowerCase().includes("dna is public"));
  }
  const seal1 = attrsOf(decode(await contract.tokenURI(1)));
  assert.equal(seal1.Discoverer.toLowerCase(), (await signers[0].getAddress()).toLowerCase());
  await expectRevert(contract.tokenURI(10001), "ERC721NonexistentToken");
});

test("oracle price bounds and constructor feed probe", async () => {
  const { ethers, signers, feed, contract } = await deploy();
  await contract.setMinted(20);
  await feed.setAnswer(50_000_000n); // $0.50 with 8 decimals: below $1 floor
  await expectRevert(contract.quoteToll(), "BadPrice");
  await feed.setAnswer(20_000_000n * 10n ** 8n); // $20M: above ceiling
  await expectRevert(contract.quoteToll(), "BadPrice");
  await feed.setAnswer(2000n * 10n ** 8n);
  const [, requiredWei] = await contract.quoteToll();
  assert.ok(requiredWei > 0n);
  // Constructor refuses a broken/stale feed instead of bricking later.
  const factory = await ethers.getContractFactory("Ouroboros");
  const badFeed = await (await ethers.getContractFactory("MockPriceFeed")).deploy(8, 1n);
  await expectRevert(
    factory.deploy(await signers[0].getAddress(), await badFeed.getAddress()),
    "BadPrice",
  );
  // Constructor refuses treasury == the contract itself.
  const deployer = signers[0];
  const nonce = await deployer.getNonce();
  const predicted = ethers.getCreateAddress({ from: await deployer.getAddress(), nonce });
  await expectRevert(factory.deploy(predicted, await feed.getAddress()), "ZeroAddress");
});

test("gas-griefing treasury cannot brick or drain a mint; share becomes claimable", async () => {
  const { ethers, contract, signers } = await deploy();
  const grief = await (await ethers.getContractFactory("GasGriefReceiver")).deploy();
  // Point a fresh contract's treasury at the griefing receiver.
  const feedAddr = await contract.priceFeed();
  const fresh = await (await ethers.getContractFactory("OuroborosTestHarness")).deploy(
    await grief.getAddress(),
    feedAddr,
  );
  await fresh.setMinted(20);
  const { requiredWei, receipt } = await mintNext(fresh, signers[0]);
  const devWei = requiredWei - (requiredWei * 4000n) / 10000n;
  assert.equal(await fresh.claimable(await grief.getAddress()), devWei);
  assert.equal(await fresh.totalClaimable(), devWei);
  assert.ok(receipt.gasUsed < 600_000n, `mint gas bounded, got ${receipt.gasUsed}`);
  await grief.setBurn(false);
  await grief.execute(
    await fresh.getAddress(),
    fresh.interface.encodeFunctionData("withdrawClaim"),
  );
  assert.equal(await fresh.claimable(await grief.getAddress()), 0n);
  assert.equal(await fresh.totalClaimable(), 0n);
});

test("accounting invariant: balance covers loopVault + totalClaimable", async () => {
  const ctx = await deploy({ treasuryMock: true });
  const { contract, signers, provider } = ctx;
  await contract.setMinted(20);
  await mintNext(contract, signers[0]); // dev share -> claimable (rejecting treasury)
  await mintNext(contract, signers[1]);
  const balance = BigInt(
    await provider.request({
      method: "eth_getBalance",
      params: [await contract.getAddress(), "latest"],
    }),
  );
  const vault = await contract.loopVault();
  const claimableTotal = await contract.totalClaimable();
  assert.ok(claimableTotal > 0n);
  assert.ok(balance >= vault + claimableTotal, `${balance} >= ${vault} + ${claimableTotal}`);
  assert.equal(balance, vault + claimableTotal); // no forced ETH in this scenario
});

test("Loop 20 tally stays correct across many retry rounds", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, {
    loopId: 20,
    balance: ETH,
    weights: [40n, 30n, 30n],
    openedAt: t,
  });
  // Three failed rounds, each with a fresh accepted proposal.
  for (let round = 0; round < 3; round++) {
    await proposeAndAccept(contract, signers[0], signers[9], 20, `Round ${round}`);
    await increaseTime(provider, 8 * DAY + 1);
    await contract.advance(20); // no votes -> retry
    const loop = await contract.loopOf(20);
    assert.equal(loopField(loop, L.phase), 1n);
    assert.equal(loopField(loop, L.round), BigInt(round + 1));
    assert.equal(loopField(loop, L.proposalCount), BigInt(round + 1));
  }
  // Fourth round succeeds; tally must count only this round's proposal.
  const winner = await proposeAndAccept(contract, signers[1], signers[10], 20, "Final");
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(20, winner);
  await contract.connect(signers[1]).vote(20, winner);
  await contract.connect(signers[2]).vote(20, 0);
  await increaseTime(provider, 5 * DAY);
  await contract.advance(20);
  const loop = await contract.loopOf(20);
  assert.equal(loopField(loop, L.phase), 3n); // timelock
  assert.equal(loopField(loop, L.winnerId), BigInt(winner));
  assert.equal(loopField(loop, L.payout), ETH);
});

// ------------------------------------------------------------ claimable
test("treasury rejecting ETH gets claimable, mint not bricked, withdraw works", async () => {
  const ctx = await deploy({ treasuryMock: true });
  const { contract, mock } = ctx;
  await contract.setMinted(20);
  const { requiredWei } = await mintNext(contract, ctx.signers[0]);
  const devWei = requiredWei - (requiredWei * 4000n) / 10000n;
  assert.equal(await contract.claimable(await mock.getAddress()), devWei);
  // withdraw while still rejecting: reverts, credit restored
  const withdrawData = contract.interface.encodeFunctionData("withdrawClaim");
  await expectRevert(mock.execute(await contract.getAddress(), withdrawData), "PayFailed");
  assert.equal(await contract.claimable(await mock.getAddress()), devWei);
  await mock.setAcceptsEth(true);
  await mock.execute(await contract.getAddress(), withdrawData);
  assert.equal(await contract.claimable(await mock.getAddress()), 0n);
  const bal = await ctx.provider.request({
    method: "eth_getBalance",
    params: [await mock.getAddress(), "latest"],
  });
  assert.equal(BigInt(bal), devWei);
});

test("refund rejecting minter gets claimable excess", async () => {
  const ctx = await deploy();
  const { ethers, contract, signers } = ctx;
  const mock = await (await ethers.getContractFactory("RejectingReceiver")).deploy();
  await contract.setMinted(20);
  const [, requiredWei] = await contract.quoteToll();
  const [nextId, challenge] = await contract.head();
  const found = search(challenge, Number(nextId), 1);
  const mintData = contract.interface.encodeFunctionData("mint", [found.nonce]);
  const excess = 500n;
  await mock.execute(await contract.getAddress(), mintData, { value: requiredWei + excess });
  assert.equal(await contract.ownerOf(21), await mock.getAddress());
  assert.equal(await contract.claimable(await mock.getAddress()), excess);
  await mock.setAcceptsEth(true);
  await mock.execute(
    await contract.getAddress(),
    contract.interface.encodeFunctionData("withdrawClaim"),
  );
  assert.equal(await contract.claimable(await mock.getAddress()), 0n);
  await expectRevert(contract.connect(signers[0]).withdrawClaim(), "NothingToClaim");
});

// ------------------------------------------------------------ loop: real 500
test("loop happy path: 500 mints, anchored windows, quorum, timelock, release", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const minters = signers.slice(0, 5);
  await mintMany(contract, minters, 500);
  let loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.phase), 1n); // proposals
  assert.ok(loopField(loop, L.balance) > 0n);
  assert.equal(loopField(loop, L.eligible), loopField(loop, L.balance));
  const proposeDeadline = Number(loopField(loop, L.deadline));
  const openedAt = proposeDeadline - 3 * DAY;

  const recipient = signers[9];
  const proposalId = await proposeAndAccept(contract, minters[0], recipient);
  // double proposal + ineligible proposal revert
  await expectRevert(
    contract.connect(minters[0]).propose(1, await recipient.getAddress(), 3, "Again", "x", ""),
    "AlreadyProposed",
  );
  await expectRevert(
    contract.connect(signers[10]).propose(1, await recipient.getAddress(), 3, "No weight", "x", ""),
    "Ineligible",
  );
  // vote too early
  await expectRevert(contract.connect(minters[0]).vote(1, proposalId), "BadPhase");
  await expectRevert(contract.advance(1), "TooEarly");

  // jump into voting window without calling advance: effective phase flips,
  // deadline stays anchored at openedAt + 8d even when advance is late.
  await increaseTime(provider, 4 * DAY);
  loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.phase), 2n);
  assert.equal(Number(loopField(loop, L.deadline)), openedAt + 8 * DAY);
  await contract.advance(1); // late flip must not extend
  loop = await contract.loopOf(1);
  assert.equal(Number(loopField(loop, L.deadline)), openedAt + 8 * DAY);
  // proposals closed now
  await expectRevert(
    contract.connect(minters[1]).propose(1, await recipient.getAddress(), 3, "Late", "x", ""),
    "BadPhase",
  );

  await contract.connect(minters[0]).vote(1, proposalId);
  await contract.connect(minters[1]).vote(1, proposalId);
  await contract.connect(minters[2]).vote(1, proposalId);
  await contract.connect(minters[3]).vote(1, 0); // abstain counts as showing up
  await expectRevert(contract.connect(minters[0]).vote(1, proposalId), "AlreadyVoted");
  loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.voterCount), 4n);
  assert.ok(loopField(loop, L.participating) > loopField(loop, L.eligible) / 2n);

  // tally only at/after openedAt+8d
  await expectRevert(contract.advance(1), "TooEarly");
  await increaseTime(provider, 4 * DAY + 10);
  const balanceBefore = loopField(await contract.loopOf(1), L.balance);
  await contract.advance(1);
  loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.phase), 3n); // timelock
  assert.equal(loopField(loop, L.payout), balanceBefore);
  assert.equal(loopField(loop, L.winner), await recipient.getAddress());
  await expectRevert(contract.releaseLoop(1), "TooEarly");

  await increaseTime(provider, 2 * DAY + 1);
  const recipBefore = BigInt(
    await provider.request({ method: "eth_getBalance", params: [await recipient.getAddress(), "latest"] }),
  );
  const vaultBefore = await contract.loopVault();
  await contract.connect(signers[11]).releaseLoop(1); // anyone; caller gets nothing
  const recipAfter = BigInt(
    await provider.request({ method: "eth_getBalance", params: [await recipient.getAddress(), "latest"] }),
  );
  assert.equal(recipAfter - recipBefore, balanceBefore);
  loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.phase), 4n);
  assert.equal(loopField(loop, L.claimablePending), 0n);
  assert.equal(await contract.loopVault(), vaultBefore - balanceBefore);
});

// ------------------------------------------------------------ loop: seeded
test("tie fails and rolls forward; abstain-only fails", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { weights: [40n, 40n, 20n], openedAt: t });
  const p1 = await proposeAndAccept(contract, signers[0], signers[9], 1, "A");
  const p2 = await proposeAndAccept(contract, signers[1], signers[10], 1, "B");
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(1, p1);
  await contract.connect(signers[1]).vote(1, p2);
  await contract.connect(signers[2]).vote(1, 0);
  await increaseTime(provider, 5 * DAY);
  await contract.advance(1);
  const loop1 = await contract.loopOf(1);
  assert.equal(loopField(loop1, L.phase), 5n); // rolled
  assert.equal(loopField(loop1, L.balance), 0n);
  const loop2 = await contract.loopOf(2);
  assert.equal(loopField(loop2, L.balance), ETH); // rolled into accumulating loop 2
  assert.equal(loopField(loop2, L.eligible), 0n); // roll does not add eligible weight
});

test("abstain-only quorum still fails; late advance tallies directly", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { weights: [40n, 30n, 30n], openedAt: t });
  await proposeAndAccept(contract, signers[0], signers[9]);
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(1, 0);
  await contract.connect(signers[1]).vote(1, 0);
  await contract.connect(signers[2]).vote(1, 0);
  const vaultBefore = await contract.loopVault();
  await increaseTime(provider, 30 * DAY); // advance very late: windows do not stretch
  await contract.advance(1);
  assert.equal(loopField(await contract.loopOf(1), L.phase), 5n);
  assert.equal(loopField(await contract.loopOf(2), L.balance), ETH);
  assert.equal(await contract.loopVault(), vaultBefore); // roll is internal
});

test("no quorum rolls; roll skips voting loop, lands in accumulating", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { loopId: 1, weights: [40n, 30n, 30n], openedAt: t });
  // loop 2 already in its voting window, loop 3 accumulating
  await contract.seedLoop(2, 0n, 100n, t - 4 * DAY, 2);
  const p1 = await proposeAndAccept(contract, signers[0], signers[9]);
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(1, p1); // 40/100, 1 voter: no quorum
  await increaseTime(provider, 5 * DAY);
  await contract.advance(1);
  assert.equal(loopField(await contract.loopOf(1), L.phase), 5n);
  assert.equal(loopField(await contract.loopOf(2), L.balance), 0n);
  assert.equal(loopField(await contract.loopOf(3), L.balance), ETH);
});

test("roll lands in a loop still in its proposal window", async () => {
  const ctx = await deploy();
  const { contract, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { loopId: 1, weights: [100n], openedAt: t - 8 * DAY, phase: 2 });
  await contract.seedLoop(2, 0n, 50n, t, 1); // proposal window open
  await contract.advance(1); // no votes -> fail -> roll
  assert.equal(loopField(await contract.loopOf(2), L.balance), ETH);
  assert.equal(await contract.stranded(), 0n);
});

test("stranded when no loop can take the roll; Loop 20 retry absorbs and allows fresh proposals", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  // Loop 20 in proposal window now; its proposer will need a fresh slot on retry.
  await seedLoopWithWeights(ctx, {
    loopId: 20,
    balance: 2n * ETH,
    weights: [40n, 30n, 30n],
    openedAt: t,
  });
  const oldProposal = await proposeAndAccept(contract, signers[0], signers[9], 20, "Old");
  assert.equal(await contract.hasProposed(20, await signers[0].getAddress()), true);
  // Loop 19 ready to tally-fail after Loop 20's proposal window has passed.
  await contract.deposit({ value: ETH });
  await contract.seedLoop(19, ETH, 100n, t, 1);

  await increaseTime(provider, 8 * DAY + 1);
  await contract.advance(19); // fails; Loop 20 no longer in proposal window -> stranded
  assert.equal(loopField(await contract.loopOf(19), L.phase), 5n);
  assert.equal(await contract.stranded(), ETH);

  await contract.advance(20); // fails -> retry, absorbs stranded
  const loop = await contract.loopOf(20);
  assert.equal(loopField(loop, L.phase), 1n);
  assert.equal(loopField(loop, L.round), 1n);
  assert.equal(loopField(loop, L.balance), 3n * ETH);
  assert.equal(await contract.stranded(), 0n);
  assert.equal(await contract.hasProposed(20, await signers[0].getAddress()), false);

  // fresh proposal in the new round works; old proposal cannot be voted on
  const fresh = await proposeAndAccept(contract, signers[0], signers[10], 20, "Fresh");
  assert.ok(fresh > oldProposal);
  await increaseTime(provider, 3 * DAY + 1);
  await expectRevert(contract.connect(signers[1]).vote(20, oldProposal), "NotAccepted");
  await contract.connect(signers[0]).vote(20, fresh);
  await contract.connect(signers[1]).vote(20, fresh);
  await contract.connect(signers[2]).vote(20, 0);
  await increaseTime(provider, 5 * DAY);
  await contract.advance(20);
  const locked = await contract.loopOf(20);
  assert.equal(loopField(locked, L.phase), 3n);
  assert.equal(loopField(locked, L.payout), 3n * ETH);
});

test("winner rejecting ETH becomes claimable, not paid, then withdraws", async () => {
  const ctx = await deploy();
  const { ethers, contract, signers, provider } = ctx;
  const mock = await (await ethers.getContractFactory("RejectingReceiver")).deploy();
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { weights: [40n, 30n, 30n], openedAt: t });
  await contract.connect(signers[0]).propose(1, await mock.getAddress(), 3, "To mock", "desc", "");
  await mock.execute(
    await contract.getAddress(),
    contract.interface.encodeFunctionData("acceptProposal", [1, 1]),
  );
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(1, 1);
  await contract.connect(signers[1]).vote(1, 1);
  await contract.connect(signers[2]).vote(1, 0);
  await increaseTime(provider, 5 * DAY);
  await contract.advance(1);
  await increaseTime(provider, 2 * DAY + 1);
  const vaultBefore = await contract.loopVault();
  const tx = await contract.connect(signers[11]).releaseLoop(1);
  const receipt = await tx.wait();
  const names = receipt.logs
    .map((log) => {
      try {
        return contract.interface.parseLog(log)?.name;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  assert.ok(names.includes("LoopClaimable"), "LoopClaimable emitted");
  assert.ok(!names.includes("LoopReleased"), "not marked released/paid");
  const loop = await contract.loopOf(1);
  assert.equal(loopField(loop, L.phase), 4n);
  assert.equal(loopField(loop, L.claimablePending), 1n);
  assert.equal(await contract.claimable(await mock.getAddress()), ETH);
  assert.equal(await contract.loopVault(), vaultBefore - ETH);
  await mock.setAcceptsEth(true);
  await mock.execute(
    await contract.getAddress(),
    contract.interface.encodeFunctionData("withdrawClaim"),
  );
  assert.equal(await contract.claimable(await mock.getAddress()), 0n);
  // L-4: flag clears once the winner actually withdraws
  assert.equal(loopField(await contract.loopOf(1), L.claimablePending), 0n);
  const bal = await provider.request({
    method: "eth_getBalance",
    params: [await mock.getAddress(), "latest"],
  });
  assert.equal(BigInt(bal), ETH);
});

test("proposal validation: zero recipient, unaccepted vote, wrong acceptor", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { weights: [50n, 50n], openedAt: t });
  const zero = "0x0000000000000000000000000000000000000000";
  await expectRevert(contract.connect(signers[0]).propose(1, zero, 3, "T", "D", ""), "BadProposal");
  await contract.connect(signers[0]).propose(1, await signers[9].getAddress(), 3, "T", "D", "");
  await expectRevert(contract.connect(signers[8]).acceptProposal(1, 1), "NotRecipient");
  await increaseTime(provider, 3 * DAY + 1);
  await expectRevert(contract.connect(signers[0]).vote(1, 1), "NotAccepted");
  await expectRevert(contract.connect(signers[5]).vote(1, 0), "Ineligible");
});

test("Loop 20 opening absorbs stranded; supply cap enforced", async () => {
  const ctx = await deploy();
  const { contract, signers } = ctx;
  await contract.deposit({ value: ETH });
  await contract.setStranded(ETH);
  await contract.setMinted(9999);
  const { requiredWei } = await mintNext(contract, signers[0]); // seal 10,000
  const loopWei = (requiredWei * 4000n) / 10000n;
  const loop = await contract.loopOf(20);
  assert.equal(loopField(loop, L.phase), 1n);
  assert.equal(loopField(loop, L.balance), ETH + loopWei);
  assert.equal(await contract.stranded(), 0n);
  await expectRevert(contract.connect(signers[0]).mint(0), "SoldOut");
});

test("ERC-2981 royalty: 5% to treasury, interface, contractURI", async () => {
  const { contract, treasuryAddr } = await deploy();
  const [receiver, amount] = await contract.royaltyInfo(1, ETH);
  assert.equal(receiver.toLowerCase(), treasuryAddr.toLowerCase());
  assert.equal(amount, ETH / 20n); // 5%
  const [, zeroAmount] = await contract.royaltyInfo(9999, 0);
  assert.equal(zeroAmount, 0n);
  const [, oddAmount] = await contract.royaltyInfo(42, 19999n);
  assert.equal(oddAmount, 999n); // floor(19999 / 20)
  // L-5: extreme salePrice must not overflow/revert
  const max = 2n ** 256n - 1n;
  const [, maxAmount] = await contract.royaltyInfo(1, max);
  assert.equal(maxAmount, max / 20n);
  assert.equal(await contract.supportsInterface("0x2a55205a"), true); // ERC-2981
  assert.equal(await contract.supportsInterface("0x80ac58cd"), true); // ERC-721
  const uri = await contract.contractURI();
  assert.ok(uri.startsWith("data:application/json;base64,"));
  const meta = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString("utf8"));
  assert.equal(meta.name, "Ouroboros");
  assert.equal(meta.seller_fee_basis_points, 500);
  assert.equal(meta.fee_recipient.toLowerCase(), treasuryAddr.toLowerCase());
  assert.equal(meta.external_link, "https://ouroborosnft.xyz");
  assert.ok(meta.image.startsWith("data:image/svg+xml;base64,"));
  assert.ok(meta.description.includes("covered until all 10,000"));
});

// ------------------------------------------------------------ audit fixes
test("M-3: two deployments have different genesis; proof does not replay", async () => {
  const a = await deploy();
  // second deployment on the SAME chain (different address)
  const factory = await a.ethers.getContractFactory("OuroborosTestHarness");
  const contractB = await factory.deploy(a.treasuryAddr, await a.feed.getAddress());
  const b = { ...a, contract: contractB };
  const [, challengeA] = await a.contract.head();
  const [, challengeB] = await b.contract.head();
  assert.notEqual(challengeA, challengeB);
  const found = search(challengeA, 1, 1); // harness is 1-bit
  await a.contract.connect(a.signers[0]).mint(found.nonce);
  assert.equal(await a.contract.ownerOf(1), await a.signers[0].getAddress());
  // same nonce on the other deployment: only valid if it also clears there
  if (derive(challengeB, 1, 1, found.nonce).zeros < 1) {
    await expectRevert(b.contract.connect(b.signers[0]).mint(found.nonce), "InvalidProof");
  }
});

test("M-1: Loop 20 tally waits for earlier loops, then absorbs stranded into payout", async () => {
  const ctx = await deploy();
  const { contract, signers, provider } = ctx;
  const t = await now(provider);
  await seedLoopWithWeights(ctx, {
    loopId: 20,
    balance: 2n * ETH,
    weights: [40n, 30n, 30n],
    openedAt: t,
  });
  const pid = await proposeAndAccept(contract, signers[0], signers[9], 20, "Final");
  await contract.deposit({ value: ETH });
  await contract.seedLoop(19, ETH, 100n, t, 1); // will fail, no votes
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(20, pid);
  await contract.connect(signers[1]).vote(20, pid);
  await contract.connect(signers[2]).vote(20, 0);
  await increaseTime(provider, 5 * DAY);
  // Loop 19 unresolved -> Loop 20 cannot lock yet
  await expectRevert(contract.advance(20), "TooEarly");
  await contract.advance(19); // fails -> stranded (Loop 20 past proposal window)
  assert.equal(await contract.stranded(), ETH);
  await contract.advance(20); // now locks, absorbing stranded
  const loop = await contract.loopOf(20);
  assert.equal(loopField(loop, L.phase), 3n);
  assert.equal(loopField(loop, L.payout), 3n * ETH);
  assert.equal(await contract.stranded(), 0n);
  await increaseTime(provider, 2 * DAY + 1);
  const before = BigInt(
    await provider.request({ method: "eth_getBalance", params: [await signers[9].getAddress(), "latest"] }),
  );
  await contract.releaseLoop(20);
  const after = BigInt(
    await provider.request({ method: "eth_getBalance", params: [await signers[9].getAddress(), "latest"] }),
  );
  assert.equal(after - before, 3n * ETH); // stranded paid out, not locked
});

test("M-2: gas-burning winner cannot grief releaseLoop; falls back to claimable", async () => {
  const ctx = await deploy();
  const { ethers, contract, signers, provider } = ctx;
  const mock = await (await ethers.getContractFactory("GasGriefReceiver")).deploy();
  const t = await now(provider);
  await seedLoopWithWeights(ctx, { weights: [40n, 30n, 30n], openedAt: t });
  await contract.connect(signers[0]).propose(1, await mock.getAddress(), 3, "To burner", "desc", "");
  await mock.execute(
    await contract.getAddress(),
    contract.interface.encodeFunctionData("acceptProposal", [1, 1]),
  );
  await increaseTime(provider, 3 * DAY + 1);
  await contract.connect(signers[0]).vote(1, 1);
  await contract.connect(signers[1]).vote(1, 1);
  await contract.connect(signers[2]).vote(1, 0);
  await increaseTime(provider, 5 * DAY);
  await contract.advance(1);
  await increaseTime(provider, 2 * DAY + 1);
  // modest gas limit: previously reverted / needed ~8M
  const tx = await contract.connect(signers[11]).releaseLoop(1, { gasLimit: 600_000 });
  const receipt = await tx.wait();
  assert.ok(receipt.gasUsed < 500_000n, `gasUsed ${receipt.gasUsed}`);
  assert.equal(await contract.claimable(await mock.getAddress()), ETH);
  assert.equal(loopField(await contract.loopOf(1), L.claimablePending), 1n);
  await mock.setBurn(false);
  await mock.execute(
    await contract.getAddress(),
    contract.interface.encodeFunctionData("withdrawClaim"),
  );
  assert.equal(await contract.claimable(await mock.getAddress()), 0n);
  assert.equal(loopField(await contract.loopOf(1), L.claimablePending), 0n);
});

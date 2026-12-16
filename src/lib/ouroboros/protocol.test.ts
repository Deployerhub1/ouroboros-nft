import assert from "node:assert/strict";
import test from "node:test";
import { keccak_256 } from "@noble/hashes/sha3.js";
import {
  GENESIS_SEED_HEX,
  MAX_SUPPLY,
  bytesToHex,
  challengeFor,
  commitmentOf,
  derive,
  expectedAttempts,
  generationOf,
  leadingZeroBitsHex,
  leadingZerosBinary,
  meetsDifficulty,
  randomOrigin,
  searchSync,
  verifyLink,
} from "./protocol.ts";
import { renderSeal } from "./seal.ts";
import { nibbleLsb, readTraits } from "./traits.ts";

const EMPTY = "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";
const ABC = "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45";

test("keccak matches ethereum empty and abc vectors", () => {
  assert.equal(bytesToHex(keccak_256(new Uint8Array())), `0x${EMPTY}`);
  assert.equal(bytesToHex(keccak_256(new TextEncoder().encode("abc"))), `0x${ABC}`);
});

test("generation covers the whole supply and nothing past it", () => {
  assert.equal(generationOf(1), 1);
  assert.equal(generationOf(2000), 1);
  assert.equal(generationOf(2001), 2);
  assert.equal(generationOf(10000), 5);
  assert.equal(expectedAttempts(16), 65_536);
  assert.throws(() => generationOf(0));
  assert.throws(() => generationOf(10001));
  assert.equal(MAX_SUPPLY, 10000);
});

test("leading-zero binary count matches the byte scan", () => {
  const samples = [
    `0x${"00".repeat(32)}`,
    `0x${"ff".repeat(32)}`,
    `0x${"80"}${"00".repeat(31)}`,
    `0x${"00".repeat(31)}01`,
    `0x${"00000001"}${"00".repeat(28)}`,
  ] as const;
  for (const sample of samples) {
    assert.equal(leadingZerosBinary(sample), leadingZeroBitsHex(sample));
  }
  for (let i = 0; i < 40; i++) {
    const bytes = new Uint8Array(32);
    bytes[i % 32] = (i * 17 + 3) & 0xff;
    const hex = bytesToHex(bytes);
    assert.equal(leadingZerosBinary(hex), leadingZeroBitsHex(hex), hex);
  }
});

test("genesis is domain-separated by chain and contract (M-3 parity)", () => {
  const addr = "0x00000000000000000000000000000000000000aa" as const;
  const main = challengeFor({ tokenId: 1, chainId: 4663, contractAddress: addr });
  assert.notEqual(main, challengeFor({ tokenId: 1, chainId: 46630, contractAddress: addr }));
  assert.notEqual(
    main,
    challengeFor({
      tokenId: 1,
      chainId: 4663,
      contractAddress: "0x00000000000000000000000000000000000000bb",
    }),
  );
  assert.notEqual(main, challengeFor({ tokenId: 1 }));
  assert.equal(challengeFor({ tokenId: 1, chainId: 4663, contractAddress: addr }), main);
});

test("genesis challenge is stable and token 2 depends on token 1", () => {
  const first = challengeFor({ tokenId: 1 });
  assert.equal(challengeFor({ tokenId: 1 }), first);
  assert.equal(GENESIS_SEED_HEX.length, 66);
  const found = searchSync({
    challenge: first,
    tokenId: 1,
    generation: 1,
    difficulty: 8,
    maxAttempts: 100_000,
  });
  assert.ok(found);
  const again = derive(first, 1, 1, BigInt(found.nonce));
  assert.equal(again.dna, found.dna);
  assert.equal(again.echo, found.echo);
  assert.equal(meetsDifficulty(found.echo, 8), true);
  const zeros = leadingZeroBitsHex(found.echo);
  const verdict = verifyLink({
    tokenId: 1,
    generation: 1,
    difficulty: 8,
    nonce: BigInt(found.nonce),
    challenge: first,
    embryo: found.embryo,
    dna: found.dna,
    echo: found.echo,
    extraZeros: zeros - 8,
    parent: null,
  });
  assert.equal(verdict.ok, true);
  const child = challengeFor({
    tokenId: 2,
    parentDna: found.dna,
    parentNonce: BigInt(found.nonce),
    parentGeneration: 1,
  });
  const twisted = challengeFor({
    tokenId: 2,
    parentDna: `0x${found.dna.slice(2, -1)}${found.dna.endsWith("0") ? "1" : "0"}` as `0x${string}`,
    parentNonce: BigInt(found.nonce),
    parentGeneration: 1,
  });
  assert.notEqual(child, twisted);
  assert.notEqual(child, first);
  const wrongParent = verifyLink({
    tokenId: 2,
    generation: 1,
    difficulty: 8,
    nonce: BigInt(found.nonce),
    challenge: first,
    embryo: found.embryo,
    dna: found.dna,
    echo: found.echo,
    extraZeros: 0,
    parent: { dna: found.dna, nonce: BigInt(found.nonce), generation: 1 },
  });
  assert.equal(wrongParent.ok, false);
});

test("minimal scans at 10 bits land near 1024 tries and stay unique", () => {
  const challenge = challengeFor({ tokenId: 1 });
  let origin = 0;
  let total = 0;
  const dnas = new Set<string>();
  for (let i = 0; i < 24; i++) {
    const found = searchSync({
      challenge,
      tokenId: 1,
      generation: 1,
      difficulty: 10,
      maxAttempts: 200_000,
      startNonce: origin,
    });
    assert.ok(found, `missed a 10-bit solution from ${origin}`);
    total += found.attempts;
    dnas.add(found.dna);
    const check = verifyLink({
      tokenId: 1,
      generation: 1,
      difficulty: 10,
      nonce: BigInt(found.nonce),
      challenge,
      embryo: found.embryo,
      dna: found.dna,
      echo: found.echo,
      extraZeros: found.extraZeros,
      parent: null,
    });
    assert.equal(check.ok, true);
    origin = found.nonce + 1;
  }
  const mean = total / 24;
  assert.equal(dnas.size, 24);
  assert.ok(mean > 200 && mean < 8_000, `mean ${mean}`);
});

test("a proof verifies at the bar it cleared, and commits bind the finder", () => {
  const challenge = challengeFor({ tokenId: 1 });
  const found = searchSync({
    challenge,
    tokenId: 1,
    generation: 1,
    difficulty: 12,
    maxAttempts: 200_000,
  });
  assert.ok(found);
  const zeros = leadingZeroBitsHex(found.echo);
  const ok = verifyLink({
    tokenId: 1,
    generation: 1,
    difficulty: 12,
    nonce: BigInt(found.nonce),
    challenge,
    embryo: found.embryo,
    dna: found.dna,
    echo: found.echo,
    extraZeros: zeros - 12,
    parent: null,
  });
  assert.equal(ok.ok, true);
  const tooHigh = verifyLink({
    tokenId: 1,
    generation: 1,
    difficulty: zeros + 1,
    nonce: BigInt(found.nonce),
    challenge,
    embryo: found.embryo,
    dna: found.dna,
    echo: found.echo,
    extraZeros: 0,
    parent: null,
  });
  assert.equal(tooHigh.ok, false);
  const badGen = verifyLink({
    tokenId: 1,
    generation: 2,
    difficulty: 12,
    nonce: BigInt(found.nonce),
    challenge,
    embryo: found.embryo,
    dna: found.dna,
    echo: found.echo,
    extraZeros: zeros - 12,
    parent: null,
  });
  assert.equal(badGen.ok, false);
  const finderA = `0x${"ab".repeat(20)}` as const;
  const finderB = `0x${"cd".repeat(20)}` as const;
  const secret = `0x${"11".repeat(32)}` as const;
  const commitA = commitmentOf({
    dna: found.dna,
    nonce: BigInt(found.nonce),
    secret,
    finder: finderA,
    tokenId: 1,
    challenge,
  });
  const commitB = commitmentOf({
    dna: found.dna,
    nonce: BigInt(found.nonce),
    secret,
    finder: finderB,
    tokenId: 1,
    challenge,
  });
  assert.notEqual(commitA, commitB);
});

test("traits read low nibbles and the seal is pure", () => {
  const bytes = new Uint8Array(32);
  bytes[31] = 0x2a;
  bytes[27] = 0x00;
  bytes[26] = 0x3c;
  const dna = bytesToHex(bytes);
  assert.equal(nibbleLsb(bytes, 0), 0xa);
  assert.equal(nibbleLsb(bytes, 1), 0x2);
  const traits = readTraits(dna);
  assert.equal(traits.background, 10);
  assert.equal(traits.palette.name, "Copper");
  assert.equal(traits.rank, "fixed-point");
  assert.equal(traits.bearing, 0x3c);
  assert.equal(traits.slot, 3);
  const svg = renderSeal(dna);
  assert.equal(svg, renderSeal(dna));
  assert.ok(svg.includes("#2a1c14"));
  assert.ok(svg.startsWith("<svg"));
});

test("random origins stay in a safe integer range", () => {
  for (let i = 0; i < 20; i++) {
    const origin = randomOrigin();
    assert.ok(origin >= 0 && origin < 2 ** 32);
  }
});

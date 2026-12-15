import assert from "node:assert/strict";
import test from "node:test";
import { challengeFor } from "./protocol.ts";
import {
  BEDROCK_MOTES,
  OPENING_CENTS,
  OPENING_MOTES,
  SEATS_PER_STEP,
  advanceHead,
  ashCents,
  hearthBase,
  liveMotes,
  nextAnchor,
  quoteOpen,
  requiredBits,
  staleClaim,
  tollCents,
  tollWei,
  type CoilHead,
} from "./wick.ts";

const challenge = challengeFor({ tokenId: 1 });

function head(over: Partial<CoilHead> = {}): CoilHead {
  return {
    nextId: 1,
    challenge,
    anchorMotes: OPENING_MOTES,
    lastMintMs: 1_000_000,
    minted: 0,
    ...over,
  };
}

test("the toll stays flat for 20 seals, then rises one cent, and heat only adds", () => {
  assert.equal(tollCents(0, OPENING_MOTES), 0);
  assert.equal(ashCents(0), 0);
  assert.equal(tollCents(1, OPENING_MOTES), 0);
  assert.equal(tollCents(19, OPENING_MOTES), 0);
  assert.equal(tollCents(SEATS_PER_STEP, OPENING_MOTES), 1);
  assert.equal(tollCents(SEATS_PER_STEP * 2 - 1, OPENING_MOTES), 1);
  assert.equal(tollCents(SEATS_PER_STEP * 2, OPENING_MOTES), 2);
  assert.equal(tollCents(0, 160), 0);
  assert.equal(tollCents(40, BEDROCK_MOTES), 2);
  assert.ok(tollCents(40, 160) > tollCents(40, OPENING_MOTES));
  assert.equal(OPENING_CENTS, 0);
});

test("the wick rises on a claim, cools while quiet, and a late proof loses", () => {
  const t0 = 1_000_000;
  const open = head({ lastMintMs: t0 });
  assert.equal(liveMotes(OPENING_MOTES, t0, t0, 1), OPENING_MOTES);
  assert.equal(liveMotes(OPENING_MOTES, t0, t0 + 8_000, 1), OPENING_MOTES - 1);
  assert.equal(requiredBits(OPENING_MOTES), 16);
  assert.equal(requiredBits(OPENING_MOTES - 1), 16);
  assert.equal(requiredBits(104), 13);
  assert.equal(nextAnchor(OPENING_MOTES, 0, 1), OPENING_MOTES + 5);
  assert.equal(nextAnchor(OPENING_MOTES, 4, 1), OPENING_MOTES + 1);

  const next = `0x${"ab".repeat(32)}` as const;
  const advanced = advanceHead(open, t0, 0, next);
  assert.equal(advanced.minted, 1);
  assert.equal(advanced.nextId, 2);
  assert.equal(advanced.anchorMotes, OPENING_MOTES + 5);
  assert.equal(advanced.challenge, next);
  assert.equal(staleClaim(open, 1, challenge), false);
  assert.equal(staleClaim(advanced, 1, challenge), true);

  const quiet = t0 + 8_000 * 40;
  const cooled = liveMotes(OPENING_MOTES, t0, quiet, 1);
  assert.ok(cooled < OPENING_MOTES);
  assert.ok(cooled >= hearthBase(1) - 10);
  assert.ok(cooled >= BEDROCK_MOTES);

  const sunk = liveMotes(hearthBase(1), t0, t0 + 120_000 + 8_000 * 20, 1);
  assert.equal(sunk, BEDROCK_MOTES);

  const quote = quoteOpen(open, t0);
  assert.equal(quote.tollCents, 0);
  assert.equal(quote.bits, 16);
  assert.equal(quote.soldOut, false);
  assert.equal(quote.fresh, false);

  const unopened = liveMotes(OPENING_MOTES, 0, t0 + 86_400_000, 1);
  assert.equal(unopened, OPENING_MOTES);
  const opening = quoteOpen(head({ lastMintMs: 0, minted: 0 }), t0 + 86_400_000);
  assert.equal(opening.fresh, true);
  assert.equal(opening.bits, 16);
  assert.equal(opening.tollCents, 0);
  assert.equal(opening.resting, false);
});

test("toll wei rounds up so the treasury is not shorted", () => {
  const wei = BigInt(tollWei(10, 3200));
  assert.ok(wei > 0n);
  const back = Number(wei) / 1e18 * 3200;
  assert.ok(back >= 0.1 - 1e-8);
});

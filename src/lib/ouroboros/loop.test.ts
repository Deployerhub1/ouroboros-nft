import assert from "node:assert/strict";
import test from "node:test";
import { MAX_SUPPLY } from "./protocol.ts";
import { OPENING_MOTES, tollCents, tollWei } from "./wick.ts";
import { COHORT, LOOP_COUNT, loopBounds, loopIdOf, openLoopId, splitToll } from "./loop.ts";

test("the split does not increase the toll", () => {
  for (const cents of [0, 1, 2, 3, 40, 999, 12_475]) {
    const wei = tollWei(cents, 3200);
    const split = splitToll(cents, wei);
    assert.equal(split.loopCents + split.devCents, cents);
    assert.equal(BigInt(split.loopWei) + BigInt(split.devWei), BigInt(wei));
    assert.ok(split.loopCents <= Math.floor((cents * 4) / 10));
  }
  // Dust wei stays with the collection wallet, exactly like the contract.
  const dust = splitToll(1, "3");
  assert.equal(dust.loopWei, "1");
  assert.equal(dust.devWei, "2");
});

test("10,000 seals tile into 20 loops of 500", () => {
  assert.equal(MAX_SUPPLY, 10_000);
  assert.equal(LOOP_COUNT, 20);
  assert.equal(COHORT * LOOP_COUNT, MAX_SUPPLY);
  assert.equal(loopIdOf(1), 1);
  assert.equal(loopIdOf(500), 1);
  assert.equal(loopIdOf(501), 2);
  assert.equal(loopIdOf(10_000), 20);
  assert.deepEqual(loopBounds(1), { start: 1, end: 500 });
  assert.deepEqual(loopBounds(20), { start: 9501, end: 10_000 });
  assert.equal(openLoopId(0), 1);
  assert.equal(openLoopId(500), 2);
  assert.equal(openLoopId(10_000), 20);
  assert.throws(() => loopIdOf(0));
  assert.throws(() => loopIdOf(10_001));
  assert.throws(() => loopBounds(21));
});

test("opening heat uses the 20-seat toll, not one cent per seal", () => {
  let toll = 0;
  const raised = Array.from({ length: LOOP_COUNT }, () => 0);
  for (let token = 1; token <= MAX_SUPPLY; token++) {
    const cents = tollCents(token - 1, OPENING_MOTES);
    toll += cents;
    raised[loopIdOf(token) - 1]! += splitToll(cents, "0").loopCents;
  }
  // $24,950 total at opening heat, in cents.
  assert.equal(toll, 2_495_000);
  assert.notEqual(toll, 49_995_000);
  const loopSum = raised.reduce((sum, value) => sum + value, 0);
  assert.ok(loopSum <= Math.floor((toll * 4) / 10));
  assert.ok(loopSum > 900_000);
  assert.ok(raised[19]! > raised[0]!);
});

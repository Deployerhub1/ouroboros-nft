/**
 * Proof-search Web Worker. Each worker owns one residue class of nonces
 * (origin + k*stride) so parallel workers never duplicate work.
 * Protocol: main -> {type:"start", challenge, tokenId, generation, bits, origin, stride}
 *           main -> {type:"bits", bits}   (difficulty moved while searching)
 *           main -> {type:"stop"}
 *           worker -> {type:"progress", tried, bestBits, bestEcho}
 *           worker -> {type:"hit", hit, tried, bestBits, bestEcho}
 */
import { searchRange, type Hex } from "./protocol.ts";

type StartMsg = {
  type: "start";
  challenge: Hex;
  tokenId: number;
  generation: number;
  bits: number;
  origin: number;
  stride: number;
};
type Msg = StartMsg | { type: "bits"; bits: number } | { type: "stop" };

const ctx = self as unknown as {
  postMessage: (msg: unknown) => void;
  onmessage: ((event: MessageEvent<Msg>) => void) | null;
};

let bits = 16;
let stopped = false;
let running = false;

const CHUNK = 20_000; // tries between progress posts / message checks
const PROGRESS_MS = 250;

async function run(start: StartMsg) {
  running = true;
  stopped = false;
  bits = start.bits;
  let origin = start.origin;
  let triedTotal = 0;
  let bestBits = 0;
  let bestEcho: Hex = `0x${"00".repeat(32)}` as Hex;
  let lastPost = performance.now();

  while (!stopped) {
    const result = searchRange({
      challenge: start.challenge,
      tokenId: start.tokenId,
      generation: start.generation,
      difficulty: bits,
      origin,
      stride: start.stride,
      maxAttempts: CHUNK,
    });
    triedTotal += result.tried;
    if (result.bestBits > bestBits) {
      bestBits = result.bestBits;
      bestEcho = result.bestEcho;
    }
    if (result.hit) {
      ctx.postMessage({
        type: "hit",
        hit: { ...result.hit, attempts: triedTotal },
        tried: triedTotal,
        bestBits,
        bestEcho,
      });
      running = false;
      return;
    }
    origin += CHUNK * start.stride;
    const now = performance.now();
    if (now - lastPost >= PROGRESS_MS) {
      lastPost = now;
      ctx.postMessage({ type: "progress", tried: triedTotal, bestBits, bestEcho });
      // Yield so "bits"/"stop" messages can land between chunks.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  running = false;
}

ctx.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "start") {
    if (!running) void run(msg);
  } else if (msg.type === "bits") {
    bits = msg.bits;
  } else if (msg.type === "stop") {
    stopped = true;
  }
};

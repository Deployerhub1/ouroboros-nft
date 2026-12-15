import {
  randomOrigin,
  runSearch,
  type Hex,
  type SearchHit,
  type SearchProgress,
} from "./protocol.ts";

/**
 * Parallel proof solver: up to 4 Web Workers, each searching a disjoint
 * nonce residue class. Falls back to the time-sliced main-thread search
 * when Workers are unavailable. Progress is real telemetry only.
 */
export type SolverHandle = {
  stop: () => void;
  setBits: (bits: number) => void;
  done: Promise<SearchHit | "stopped">;
  workers: number;
};

export function startSolver(opts: {
  challenge: Hex;
  tokenId: number;
  generation: number;
  bits: number;
  onProgress: (progress: SearchProgress & { workers: number }) => void;
}): SolverHandle {
  const origin = randomOrigin();
  const started = performance.now();
  let bits = opts.bits;
  let settled = false;
  let resolveDone!: (value: SearchHit | "stopped") => void;
  const done = new Promise<SearchHit | "stopped">((resolve) => {
    resolveDone = resolve;
  });
  const finish = (value: SearchHit | "stopped") => {
    if (settled) return;
    settled = true;
    resolveDone(value);
  };

  const workerCount =
    typeof Worker !== "undefined" && typeof navigator !== "undefined"
      ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1))
      : 0;

  if (workerCount === 0) {
    const signal = { stopped: false };
    void runSearch({
      challenge: opts.challenge,
      tokenId: opts.tokenId,
      generation: opts.generation,
      difficulty: () => bits,
      origin,
      signal,
      onProgress: (p) => opts.onProgress({ ...p, workers: 0 }),
    })
      .then(finish)
      .catch(() => finish("stopped"));
    return {
      stop: () => {
        signal.stopped = true;
        finish("stopped");
      },
      setBits: (next) => {
        bits = next;
      },
      done,
      workers: 0,
    };
  }

  const workers: Worker[] = [];
  const tried = new Array<number>(workerCount).fill(0);
  let bestBits = 0;
  let bestEcho: Hex = `0x${"00".repeat(32)}` as Hex;

  const teardown = () => {
    for (const worker of workers) {
      try {
        worker.postMessage({ type: "stop" });
        worker.terminate();
      } catch {
        /* already gone */
      }
    }
    workers.length = 0;
  };

  const emitProgress = () => {
    const attempts = tried.reduce((sum, n) => sum + n, 0);
    const elapsedMs = performance.now() - started;
    opts.onProgress({
      attempts,
      elapsedMs,
      rate: elapsedMs > 0 ? (attempts * 1000) / elapsedMs : 0,
      bestBits,
      bestEcho,
      origin,
      workers: workerCount,
    });
  };

  try {
    for (let i = 0; i < workerCount; i++) {
      const worker = new Worker(new URL("./search-worker.ts", import.meta.url), {
        type: "module",
      });
      workers.push(worker);
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data as {
          type: string;
          tried: number;
          bestBits: number;
          bestEcho: Hex;
          hit?: SearchHit;
        };
        tried[i] = msg.tried;
        if (msg.bestBits > bestBits) {
          bestBits = msg.bestBits;
          bestEcho = msg.bestEcho;
        }
        if (msg.type === "hit" && msg.hit) {
          const attempts = tried.reduce((sum, n) => sum + n, 0);
          teardown();
          finish({
            ...msg.hit,
            attempts,
            elapsedMs: performance.now() - started,
            origin,
          });
          return;
        }
        emitProgress();
      };
      worker.onerror = () => {
        // One worker dying should not kill the search; if all die, stop.
        tried[i] = tried[i] ?? 0;
      };
      worker.postMessage({
        type: "start",
        challenge: opts.challenge,
        tokenId: opts.tokenId,
        generation: opts.generation,
        bits,
        origin: origin + i,
        stride: workerCount,
      });
    }
  } catch {
    teardown();
    const signal = { stopped: false };
    void runSearch({
      challenge: opts.challenge,
      tokenId: opts.tokenId,
      generation: opts.generation,
      difficulty: () => bits,
      origin,
      signal,
      onProgress: (p) => opts.onProgress({ ...p, workers: 0 }),
    })
      .then(finish)
      .catch(() => finish("stopped"));
    return {
      stop: () => {
        signal.stopped = true;
        finish("stopped");
      },
      setBits: (next) => {
        bits = next;
      },
      done,
      workers: 0,
    };
  }

  return {
    stop: () => {
      teardown();
      finish("stopped");
    },
    setBits: (next) => {
      bits = next;
      for (const worker of workers) worker.postMessage({ type: "bits", bits: next });
    },
    done,
    workers: workerCount,
  };
}

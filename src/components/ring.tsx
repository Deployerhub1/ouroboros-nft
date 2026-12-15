import { cn } from "@/lib/cn";
import { formatInt, padId } from "@/lib/ouroboros/format";
import { MAX_SUPPLY } from "@/lib/ouroboros/protocol";

const STEPS = ["Search", "Find the proof", "Mint"] as const;
const SEGMENTS = 100;
const PER_SEGMENT = MAX_SUPPLY / SEGMENTS;

/** Three plain steps. step: 0 search, 1 found, 2 minting/done. */
export function ProcessRail({ step }: { step: number }) {
  return (
    <ol className="flex flex-wrap gap-2" aria-label="Mint steps">
      {STEPS.map((label, index) => {
        const state = index < step ? "done" : index === step ? "now" : "wait";
        return (
          <li
            key={label}
            aria-current={state === "now" ? "step" : undefined}
            className={cn(
              "border px-3 py-2 font-mono text-xs uppercase tracking-widest",
              state === "now" && "border-gold text-gold",
              state === "done" && "border-verde text-mist",
              state === "wait" && "border-line text-muted",
            )}
          >
            {index + 1} · {label}
          </li>
        );
      })}
    </ol>
  );
}

export function Ring({
  ready,
  discovered,
  focusId,
  searching,
  scan,
}: {
  ready: boolean;
  discovered: number;
  focusId: number;
  searching: boolean;
  scan: number | null;
}) {
  const ticks = Array.from({ length: SEGMENTS }, (_, index) => {
    const angle = -Math.PI / 2 + (index / SEGMENTS) * Math.PI * 2;
    const bucketStart = index * PER_SEGMENT + 1;
    const bucketEnd = Math.min(MAX_SUPPLY, (index + 1) * PER_SEGMENT);
    const done = discovered >= bucketEnd;
    const open = focusId >= bucketStart && focusId <= bucketEnd;
    const radius = open ? 198 : 184;
    return {
      key: index,
      x1: Math.round(240 + Math.cos(angle) * 162),
      y1: Math.round(240 + Math.sin(angle) * 162),
      x2: Math.round(240 + Math.cos(angle) * radius),
      y2: Math.round(240 + Math.sin(angle) * radius),
      done,
      open,
    };
  });
  return (
    <div className="relative mx-auto w-full max-w-sm">
      <svg
        viewBox="0 0 480 480"
        className="h-auto w-full"
        role="img"
        aria-label={`Supply ring: ${discovered} of ${MAX_SUPPLY} seals minted`}
      >
        <circle cx="240" cy="240" r="214" className="fill-none stroke-line" strokeWidth="1" />
        {ticks.map((tick) => (
          <line
            key={tick.key}
            x1={tick.x1}
            y1={tick.y1}
            x2={tick.x2}
            y2={tick.y2}
            className={cn(tick.done ? "stroke-verde" : tick.open ? "stroke-gold" : "stroke-line")}
            strokeWidth={tick.open ? 3 : 1.5}
          />
        ))}
        {searching ? (
          <g className="orbit orbit-fast">
            <circle cx="240" cy="22" r="6" className="fill-gold" />
          </g>
        ) : null}
        <text
          x="240"
          y="214"
          textAnchor="middle"
          className="fill-muted"
          style={{ fontFamily: "IBM Plex Mono, ui-monospace, monospace", fontSize: 12, letterSpacing: 3 }}
        >
          {searching ? "SEARCHING" : ready ? "NOW MINTING" : "OPENING"}
        </text>
        <text
          x="240"
          y="262"
          textAnchor="middle"
          className="fill-bone"
          style={{
            fontFamily: searching
              ? "IBM Plex Mono, ui-monospace, monospace"
              : "Fraunces, Georgia, serif",
            fontSize: searching ? 32 : 48,
          }}
        >
          {searching && scan !== null ? formatInt(scan) : ready ? `#${padId(focusId)}` : "——"}
        </text>
      </svg>
      <p className="mt-2 text-center font-mono text-xs text-muted">
        {ready
          ? `${discovered.toLocaleString("en-US")} minted of ${MAX_SUPPLY.toLocaleString("en-US")}`
          : "Opening the collection"}
      </p>
    </div>
  );
}

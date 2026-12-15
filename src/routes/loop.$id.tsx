import { Link, createFileRoute } from "@tanstack/react-router";
import { LoopDetail, LoopIntro } from "@/components/loop-panel";
import { Shell } from "@/components/shell";
import { LOOP_COUNT } from "@/lib/ouroboros/loop";

export const Route = createFileRoute("/loop/$id")({
  component: LoopIdRoute,
});

function LoopIdRoute() {
  const { id } = Route.useParams();
  const numeric = Number(id);
  const valid = Number.isInteger(numeric) && numeric >= 1 && numeric <= LOOP_COUNT;
  return (
    <Shell>
      <div className="mx-auto max-w-4xl px-4 py-8 sm:py-12">
        <Link to="/loop" className="font-mono text-xs uppercase tracking-widest text-muted">
          ← All loops
        </Link>
        {valid ? (
          <LoopIntro>
            <LoopDetail id={numeric} />
          </LoopIntro>
        ) : (
          <p className="mt-6 text-muted">Loops run from 1 to {LOOP_COUNT}.</p>
        )}
      </div>
    </Shell>
  );
}

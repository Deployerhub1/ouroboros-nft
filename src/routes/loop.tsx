import { createFileRoute } from "@tanstack/react-router";
import { LoopHome, LoopIntro } from "@/components/loop-panel";
import { Shell } from "@/components/shell";

export const Route = createFileRoute("/loop")({
  component: LoopRoute,
});

function LoopRoute() {
  return (
    <Shell>
      <div className="mx-auto max-w-4xl px-4 py-8 sm:py-12">
        <LoopIntro>
          <LoopHome />
        </LoopIntro>
      </div>
    </Shell>
  );
}

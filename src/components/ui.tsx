import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export function buttonClass(tone: "primary" | "gold" | "ghost" | "danger" = "primary") {
  return cn(
    "inline-flex min-h-12 items-center justify-center gap-2 px-4 font-sans text-sm font-medium transition-colors duration-200",
    "disabled:cursor-not-allowed disabled:opacity-40",
    tone === "primary" && "bg-mist text-ink hover:bg-bone",
    tone === "gold" && "bg-gold text-ink hover:bg-bone",
    tone === "ghost" && "border border-line bg-transparent text-bone hover:bg-raised",
    tone === "danger" && "border border-danger text-danger hover:bg-raised",
  );
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label ? `Copy ${label}` : "Copy"}
      className="min-h-11 shrink-0 px-2 font-mono text-xs text-mist"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1200);
          })
          .catch(() => setDone(false));
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/**
 * Confirmation for irreversible actions (vote, propose, abstain).
 * Native <dialog> for focus trapping + Esc; falls back gracefully.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute("open", "");
      }
    }
    if (!open && dialog.open) dialog.close();
  }, [open ]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby="confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      className="m-auto w-[min(92vw,28rem)] border border-line bg-surface p-0 text-bone backdrop:bg-black/70"
    >
      <div className="p-5 sm:p-6">
        <h2 id="confirm-title" className="font-display text-2xl text-bone">
          {title}
        </h2>
        <div className="mt-3 space-y-3 text-sm text-muted">{children}</div>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            className={cn(buttonClass("gold"), "flex-1")}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "Waiting for wallet…" : confirmLabel}
          </button>
          <button
            type="button"
            className={cn(buttonClass("ghost"), "flex-1")}
            disabled={busy}
            onClick={onCancel}
          >
            Go back
          </button>
        </div>
      </div>
    </dialog>
  );
}

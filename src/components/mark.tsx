import { cn } from "@/lib/cn";
import { padId } from "@/lib/ouroboros/format";
import { MAX_SUPPLY, type Hex } from "@/lib/ouroboros/protocol";
import { renderSeal } from "@/lib/ouroboros/seal";

/**
 * Covered seal medallion. Artwork stays covered until the whole collection
 * mints out; tokenURI follows the same rule on-chain.
 */
export function OuroMark({
  className,
  tokenId,
  chapter,
}: {
  dna?: Hex;
  className?: string;
  tokenId?: number;
  chapter?: number;
}) {
  return (
    <div
      role="img"
      aria-label={tokenId ? `Seal ${tokenId}, artwork covered` : "Ouroboros covered seal"}
      className={cn(
        "relative aspect-square w-full overflow-hidden border border-line bg-ink",
        className,
      )}
    >
      <img src="/cover.jpg" alt="" className="absolute inset-0 h-full w-full object-contain opacity-90" />
      {tokenId ? (
        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between bg-gradient-to-t from-black/85 to-transparent p-3 pt-8">
          <span className="font-display text-xl text-bone">#{padId(tokenId)}</span>
          <span className="font-mono text-[11px] uppercase tracking-widest text-muted">
            {chapter ? `Chapter ${chapter} · ` : ""}Covered
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** Revealed artwork, shown once the collection has minted out. */
export function RevealedSeal({
  dna,
  tokenId,
  className,
}: {
  dna: Hex;
  tokenId: number;
  className?: string;
}) {
  const src = `data:image/svg+xml;utf8,${encodeURIComponent(renderSeal(dna))}`;
  return (
    <img
      src={src}
      alt={`Seal ${tokenId} artwork`}
      className={cn("aspect-square w-full border border-line bg-black object-contain", className)}
    />
  );
}

/**
 * Reveal happens once, for the whole collection, when the last seal mints.
 * `totalMinted` is the collection-wide mint count (head.minted), matching
 * the contract's revealed() == (minted == MAX_SUPPLY).
 */
export function isRevealed(totalMinted: number): boolean {
  return totalMinted >= MAX_SUPPLY;
}

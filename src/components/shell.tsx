import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useHydrateChamber } from "@/lib/ouroboros/store";
import { NetworkPill, WalletPill } from "@/components/wallet";
import {
  CONTRACT_ADDRESS,
  IS_MAINNET,
  TREASURY_ADDRESS,
  explorerAddressUrl,
} from "@/lib/ouroboros/wick";
import { shortHex } from "@/lib/ouroboros/format";

const LINKS = [
  { to: "/", label: "Mint", exact: true },
  { to: "/chain", label: "Collection", exact: false },
  { to: "/loop", label: "The Loop", exact: false },
  { to: "/codex", label: "How it works", exact: false },
] as const;

export function Shell({ children }: { children: ReactNode }) {
  useHydrateChamber();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return (
    <div className="min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:bg-mist focus:px-3 focus:py-2 focus:text-ink"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <Link to="/" className="font-display text-2xl text-bone">
            Ouroboros
          </Link>
          <NetworkPill className="order-3 sm:order-none" />
          <nav aria-label="Main" className="order-4 flex w-full items-center gap-1 sm:order-none sm:ml-2 sm:w-auto">
            {LINKS.map((item) => {
              const active = item.exact ? pathname === item.to : pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-11 items-center px-2.5 text-sm sm:px-3",
                    active ? "text-bone underline decoration-gold underline-offset-8" : "text-muted hover:text-bone",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto">
            <WalletPill />
          </div>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className="mx-auto max-w-6xl border-t border-line px-4 py-10">
        <p className="max-w-2xl text-sm text-muted">
          10,000 seals on Robinhood Chain. Your browser searches for a proof; the first confirmed
          mint keeps the seal. The first 20 seals are free, then the mint price rises by 1 cent
          every 20 seals. 40% of each price stays in The Loop for that group of 500 and is voted to
          one recipient — it is not paid to holders. Holding a seal pays you nothing. There is no
          token.
        </p>
        <p className="mt-4 text-sm text-gold">
          Only mint from ouroborosnft.xyz. We will never DM you a mint link.
        </p>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 font-mono text-xs text-muted">
          {CONTRACT_ADDRESS ? (
            <a
              className="underline decoration-line underline-offset-4 hover:text-bone"
              href={explorerAddressUrl(CONTRACT_ADDRESS)}
              target="_blank"
              rel="noreferrer"
            >
              Contract {shortHex(CONTRACT_ADDRESS, 6, 4)} ↗
            </a>
          ) : (
            <span>Contract not pinned yet</span>
          )}
          <a
            className="underline decoration-line underline-offset-4 hover:text-bone"
            href={explorerAddressUrl(TREASURY_ADDRESS)}
            target="_blank"
            rel="noreferrer"
          >
            Collection wallet {shortHex(TREASURY_ADDRESS, 6, 4)} ↗
          </a>
          <span>{IS_MAINNET ? "Mainnet · real ETH" : "Testnet · no real value"}</span>
        </div>
      </footer>
    </div>
  );
}

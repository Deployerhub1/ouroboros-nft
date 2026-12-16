import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useHydrateChamber } from "@/lib/ouroboros/store";
import { NetworkPill, WalletPill } from "@/components/wallet";
import {
  CONTRACT_ADDRESS,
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
          <a
            href="https://opensea.io/collection/ouroboros-687151552"
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex min-h-11 items-center px-2 text-sm text-muted hover:text-bone"
          >
            OpenSea ↗
          </a>
          <a
            href="https://x.com/ouroboroNF"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center px-2 text-sm text-muted hover:text-bone"
          >
            @ouroboroNF ↗
          </a>
          <div>
            <WalletPill />
          </div>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className="mx-auto max-w-6xl border-t border-line px-4 py-10">
        <p className="max-w-2xl text-sm text-muted">
          10,000 seals, each found by proof-of-work and sealed until mint-out. 40% of every mint
          pools into The Loop, voted by minters to one recipient per 500 seals.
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
              href="https://x.com/ouroboroNF"
              target="_blank"
              rel="noreferrer"
            >
              @ouroboroNF ↗
            </a>
        </div>
      </footer>
    </div>
  );
}

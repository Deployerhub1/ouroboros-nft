import { Link, createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Shell } from "@/components/shell";
import { NetworkPill } from "@/components/wallet";
import { formatInt } from "@/lib/ouroboros/format";
import { MAX_SUPPLY, expectedAttempts } from "@/lib/ouroboros/protocol";
import {
  CONTRACT_ADDRESS,
  IS_MAINNET,
  ROBINHOOD,
  TREASURY_ADDRESS,
  explorerAddressUrl,
} from "@/lib/ouroboros/wick";
import { shortHex } from "@/lib/ouroboros/format";

export const Route = createFileRoute("/codex")({
  component: HowItWorksPage,
});

function HowItWorksPage() {
  return (
    <Shell>
      <div className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-mono text-xs uppercase tracking-widest text-muted">
            Plain words first, math after
          </p>
          <NetworkPill />
        </div>
        <h1 className="mt-3 font-display text-4xl text-bone sm:text-5xl">How it works</h1>
        <p className="mt-4 text-lg text-muted">
          Ouroboros is a {MAX_SUPPLY.toLocaleString("en-US")}-seal collection on{" "}
          {ROBINHOOD.chainName}. You do not pick a picture. Your browser searches for a proof, your
          wallet sends that proof as a transaction, and the contract checks the math. Holding a
          seal does not pay you. There is no token.
        </p>

        <Section title="The three steps">
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              <strong className="text-bone">Search (free).</strong> Your browser tries numbers
              until one produces a proof that clears the current difficulty. At 16 bits, about 1
              in {formatInt(expectedAttempts(16))} tries works. There is no progress bar — each
              try is a fresh coin flip.
            </li>
            <li>
              <strong className="text-bone">Find the proof.</strong> The proof fixes your seal's
              identity and artwork. It does not reserve the seal.
            </li>
            <li>
              <strong className="text-bone">Mint (one transaction).</strong> You pay the mint
              price + gas once, in ETH. The contract verifies the proof and records you as the
              original minter forever.
            </li>
          </ol>
          <p className="mt-3 border-l-2 border-gold pl-3">
            This is a race. Anyone can find a valid proof for the same seal. Only the first
            confirmed mint keeps it — and a proof visible in a pending transaction can be copied
            by someone faster. Mint promptly and don't share your proof before it confirms.
          </p>
        </Section>

        <Section title="Price & heat">
          <p>
            The first 20 seals are free. After that, the base price rises by 1 cent every 20 seals
            minted. When minting is busy, “heat” can push the price a little higher and make the
            search harder (up to 20 bits); when it's quiet, heat cools and both settle back —
            never below the base price. The contract quotes the exact ETH amount before you sign,
            using its price feed, and rejects payments outside a small tolerance. You pay once:
            40% stays in The Loop, 60% goes to the collection wallet. Nothing is added on top.
            Gas is always required, even for a free seal.
          </p>
        </Section>

        <Section title="Artwork & reveal">
          <p>
            Every seal shows the covered collection mark while the collection is minting. When
            the last of the 10,000 seals mints, the artwork reveals for every seal at once — here
            and in marketplaces. Until then, nobody sees their picture.
          </p>
        </Section>

        <Section title="The Loop">
          <p>
            Every group of 500 seals is a Loop holding 40% of its mint prices. When the group
            fills: 3 days for original minters who paid to propose one recipient each (the
            recipient must accept), 5 days to vote with your whole share or abstain, then a 2-day
            wait before anyone can release the payment. Winning needs over half of all share
            taking part, from at least 3 minters; the proposal with the most share wins. A tie or
            low turnout rolls the money into a later loop — never to the team, voters, or holders.
            Selling your seal does not move your share. Free mints have no share.{" "}
            <Link to="/loop" className="text-mist underline underline-offset-4">
              See The Loop
            </Link>
          </p>
        </Section>

        <Section title="Questions">
          <Faq q="Do I choose my artwork?">
            No. The proof you find determines it, and it stays covered until the whole collection has minted out.
          </Faq>
          <Faq q="What does it cost in total?">
            Mint price (shown in dollars and exact ETH on the mint card) + network gas. Searching
            is free. Even a free mint needs gas.
          </Faq>
          <Faq q="How long does searching take?">
            No guarantee — it's luck per try. Faster devices try more per second; this site uses
            up to 4 search workers. Keep the tab open.
          </Faq>
          <Faq q="Can someone steal my seal?">
            If they confirm a valid mint first, yes — that's the race. Don't publish your proof
            before confirming.
          </Faq>
          <Faq q="Do I earn anything for holding?">
            No. No token, no payout, no yield. 40% of mint prices fund The Loop's vote, paid to one
            chosen recipient — not to holders.
          </Faq>
          <Faq q="I sold my seal. Do I still vote?">
            Your voting share stays with you, the original minter. The buyer gets the seal, not
            the share.
          </Faq>
          <Faq q="What if the vote fails?">
            Funds roll to a later loop. If the final loop fails, they stay in the contract and the
            vote can be retried with fresh proposals.
          </Faq>
          <Faq q={IS_MAINNET ? "Is this mainnet?" : "Is this real money?"}>
            {IS_MAINNET ? (
              <>
                Yes — Robinhood Chain mainnet, real ETH.{" "}
                {CONTRACT_ADDRESS ? (
                  <>
                    Contract{" "}
                    <a
                      className="text-mist underline underline-offset-4"
                      href={explorerAddressUrl(CONTRACT_ADDRESS)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {shortHex(CONTRACT_ADDRESS, 6, 4)}
                    </a>{" "}
                    — verify it matches before signing.
                  </>
                ) : (
                  "The contract address will be pinned on this page before minting opens."
                )}
              </>
            ) : (
              "No — this is Robinhood Chain testnet, a rehearsal with no real value. Mainnet minting will use a pinned contract address published on this page."
            )}
          </Faq>
        </Section>

        <details className="mt-10 border border-line bg-surface p-5">
          <summary className="min-h-11 font-display text-xl text-bone">
            The math, for the curious ▾
          </summary>
          <div className="mt-4 space-y-3 text-sm text-muted">
            <p>
              Each seal has one open challenge (a 32-byte hash). Seal 1 starts from a fixed genesis
              string; every later challenge mixes the previous seal's DNA with the nonce that
              found it. From the challenge, seal id, chapter, and a tried nonce, three hashes are
              fixed: the <em>embryo</em> folds the nonce into the challenge, the <em>DNA</em>{" "}
              folds the embryo back in, and the <em>echo</em> hashes DNA against embryo and
              challenge. The proof is valid when the echo has enough leading zero bits.
            </p>
            <p>
              Difficulty (“heat”) is counted in motes in the contract: 8 motes = 1 bit, opening at
              128 motes (16 bits), ceiling 160 (20 bits). Each mint adds 5 motes, damped by extra
              zero bits; quiet cools 1 mote every 8 seconds down to the chapter floor, which sinks
              a little after 2 quiet minutes, never below 14 bits.
            </p>
            <p>
              Mint price in cents is <code>max(ash, round(ash × motes / 128))</code> where{" "}
              <code>ash = floor(minted / 20)</code>. At opening heat the whole collection would
              total $24,950. The contract converts cents to ETH with its price feed and enforces
              the amount on-chain; excess within tolerance is refunded.
            </p>
            <p>
              Collection wallet:{" "}
              <a
                className="font-mono text-mist underline underline-offset-4"
                href={explorerAddressUrl(TREASURY_ADDRESS)}
                target="_blank"
                rel="noreferrer"
              >
                {TREASURY_ADDRESS}
              </a>
            </p>
          </div>
        </details>
      </div>
    </Shell>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="font-display text-3xl text-bone">{title}</h2>
      <div className="mt-3 text-muted">{children}</div>
    </section>
  );
}

function Faq({ q, children }: { q: string; children: ReactNode }) {
  return (
    <details className="border-b border-line py-3">
      <summary className="min-h-11 font-medium text-bone">{q}</summary>
      <p className="mt-2 text-sm text-muted">{children}</p>
    </details>
  );
}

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
          {ROBINHOOD.chainName}. You do not pick a picture — you find it. Your browser cracks a
          proof-of-work puzzle, your wallet sends the proof, and the contract verifies the math
          and records you as that seal's discoverer forever.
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
            It's a race: the first confirmed mint keeps the seal. Found a proof? Mint promptly.
          </p>
        </Section>

        <Section title="Price & heat">
          <p>
            The first 20 seals are free. After that, the base price rises by 1 cent every 20 seals
            minted. When minting is busy, “heat” can push the price a little higher and make the
            search harder (up to 20 bits); when it's quiet, heat cools and both settle back —
            never below the base price. The exact ETH amount is shown before you sign. You pay once:
            40% stays in The Loop, 60% goes to the treasury. Nothing is added on top.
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
            low turnout rolls the money into a later loop, where minters vote again.
            Selling your seal does not move your share. Free mints have no share.{" "}
            <Link to="/loop" className="text-mist underline underline-offset-4">
              See The Loop
            </Link>
          </p>
        </Section>

        <Section title="The mechanism">
          <p>
            Most collections are minted from a folder of pictures someone made in advance.
            Ouroboros has no folder. Each seal is a math puzzle with exactly one open slot: your
            browser searches for a number whose proof clears the current difficulty, and the
            contract — not a server, not a team — checks the math and mints. Until that moment,
            the seal does not exist.
          </p>
          <div className="mt-5 grid grid-cols-2 border border-line sm:grid-cols-3">
            {(
              [
                ["65,536", "average tries at 16 bits"],
                ["1,048,576", "average tries at 20 bits"],
                ["×2", "harder with every extra bit"],
                ["5 × 2,000", "chapters, rising floors"],
                ["20 × 500", "loops, 40% pooled"],
                ["$24,950", "all 10,000 at opening heat"],
              ] as Array<[string, string]>
            ).map(([value, label], i) => (
              <div
                key={label}
                className={`border-line p-4 ${i % 2 === 1 ? "border-l sm:border-l-0" : ""} ${i >= 2 ? "border-t sm:border-t-0" : ""} ${i % 3 !== 0 ? "sm:border-l" : ""} ${i >= 3 ? "sm:border-t" : ""}`}
              >
                <p className="font-display text-2xl text-bone">{value}</p>
                <p className="mt-1 font-mono text-[11px] uppercase tracking-widest text-muted">
                  {label}
                </p>
              </div>
            ))}
          </div>
          <h3 className="mt-6 font-display text-2xl text-bone">Difficulty that breathes</h3>
          <p className="mt-2">
            The search opens at 16 bits — about 1 in {formatInt(expectedAttempts(16))} tries
            works, a hunt you can watch. Every mint stokes the heat toward the 20-bit ceiling,
            where the average hunt passes a million tries. When minting goes quiet, heat cools
            back down. Five chapters of 2,000 seals raise the floor as the collection grows, and
            heat never falls below 14 bits — a late seal is always harder-won than an early one.
          </p>
          <h3 className="mt-6 font-display text-2xl text-bone">A price in pennies</h3>
          <p className="mt-2">
            The first 20 seals are free. From there the price rises by one cent every 20 seals:
            seal 500 costs about 24 cents at opening heat, seal 5,000 about $2.49, and the final
            seal $4.99. Mint the whole collection at opening heat and it totals $24,950 — of
            which 40% pools into The Loop, loop by loop, for minters to vote to one recipient.
          </p>
          <h3 className="mt-6 font-display text-2xl text-bone">Sealed, then all at once</h3>
          <p className="mt-2">
            Every seal wears the covered mark while minting runs. There is no early reveal, no
            rarity peek, no choosing: when seal 10,000 mints, all 10,000 artworks reveal in the
            same moment. The artwork and metadata live fully on-chain — no server to switch off —
            the discoverer of each seal is recorded forever, even after a sale, and secondary
            sales carry a 5% royalty.
          </p>
          <p className="mt-4 border-l-2 border-gold pl-3">
            One seal at a time. One open puzzle. The first confirmed mint keeps it — that race is
            the collection.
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
            No guarantee — it's luck per try. Faster devices try more per second. Keep the tab open.
          </Faq>
          <Faq q="Can someone steal my seal?">
            If they confirm a valid mint first, yes — that's the race. Don't publish your proof
            before confirming.
          </Faq>
          <Faq q="I sold my seal. Do I still vote?">
            Your voting share stays with you, the original minter. The buyer gets the seal, not
            the share.
          </Faq>
          <Faq q="What if the vote fails?">
            Funds roll to a later loop. If the final loop fails, they stay in the contract and the
            vote can be retried with fresh proposals.
          </Faq>
          <Faq q={IS_MAINNET ? "Which contract am I signing?" : "Is this real money?"}>
            {IS_MAINNET ? (
              <>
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
            The numbers, plainly ▾
          </summary>
          <div className="mt-4 space-y-3 text-sm text-muted">
            <p>
              Search difficulty (“heat”) opens at 16 bits and can rise to 20 bits when minting is
              busy. Quiet periods cool it back down toward each chapter's floor, never below
              14 bits. Harder heat means a longer average search.
            </p>
            <p>
              The first 20 seals are free. After that the base mint price rises by 1 cent for
              every 20 seals minted, and busy heat can raise it a little above the base — never
              below it. At opening heat the whole collection would total $24,950. You pay once,
              in ETH, at the price shown before you sign.
            </p>
            <p>
              Of every mint price, 40% pools into The Loop for original minters to vote to one
              recipient, and 60% goes to the treasury. Nothing is added on top.
            </p>
            <p>
              Treasury:{" "}
              <a
                className="font-mono text-mist underline underline-offset-4"
                href={explorerAddressUrl(TREASURY_ADDRESS)}
                target="_blank"
                rel="noreferrer"
              >
                {TREASURY_ADDRESS}
              </a>
            </p>
            <p>
              Updates on X:{" "}
              <a
                className="text-mist underline underline-offset-4"
                href="https://x.com/ouroboroNF"
                target="_blank"
                rel="noreferrer"
              >
                @ouroboroNF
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

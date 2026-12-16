# Ouroboros

You don't pick a picture. You find the seal, then you mint it.

A 10,000-seal collection on Robinhood Chain. Your browser searches for a
mathematical proof (a nonce whose embryo/DNA/echo hashes clear the current
difficulty), your wallet sends that proof as one transaction, and the contract
checks the math. Holding a seal pays you nothing. There is no token.

- **Difficulty ("heat")** opens at 16 bits, rises when seals mint, cools while
  quiet, and rests on a chapter floor. 5 chapters of 2,000 seals.
- **Mint price:** first 20 seals free (gas still required), then 1 cent per 20
  seals minted, with busy heat able to raise it a little. The contract enforces
  the price using a Chainlink ETH/USD feed; you pay once, in ETH.
- **The Loop:** 40% of every mint price stays in the contract, grouped by 500
  seals. Original minters who paid vote on one recipient for the whole balance
  (3 days proposals, 5 days voting, 2-day wait, then anyone can release).
  The other 60% goes to the collection wallet. Nothing is added on top.
- **Artwork** stays covered while the collection is minting. When the last of
  the 10,000 seals mints, every seal reveals at once.
- **It is a race:** anyone can find a valid proof for the same seal; only the
  first confirmed mint keeps it, and pending proofs can be copied.

## Develop

```bash
npm install
npm run typecheck
npm test              # protocol / wick / loop / DB integrity (16 tests)
npm run test:contract # Hardhat contract suite (22 tests)
npm run build:dev
```

## Keeper

A contract can't pay a Loop winner by itself — something has to call it.
`scripts/keeper.mjs` does that: every run it checks all 20 loops, advances
any whose proposal/voting window has passed, and releases locked payments
once the 2-day wait ends, so winners are paid automatically. Anyone may call
the same functions; the keeper receives nothing. It runs on a schedule via
`.github/workflows/keeper.yml` (every 15 minutes). Setup: repo secret
`KEEPER_PRIVATE_KEY` (a dedicated low-balance gas wallet — never the treasury
or a personal wallet), repo variables `CONTRACT_ADDRESS` and `RPC_URL`, plus
`CONFIRM_MAINNET=4663` before pointing it at mainnet. Check what it would do
with `CONTRACT_ADDRESS=… RPC_URL=… node scripts/keeper.mjs --dry-run`.

Copy `.env.example` to your deployment env. Minting stays disabled until a
contract address is pinned (`VITE_CONTRACT_ADDRESS`). See
`LAUNCH-CHECKLIST.md` before any deployment and `FIXED-DESIGN.md` for the
design contract. Collection wallet:
`0xA2E54124772F858196B334e9E7080Cdf4b602Cb1`.

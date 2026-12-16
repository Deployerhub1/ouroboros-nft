#!/usr/bin/env node
/**
 * Ouroboros Loop keeper.
 *
 * Loops cannot pay winners by themselves — a contract only runs when a
 * transaction calls it. This keeper is that caller: it advances loops whose
 * proposal/voting windows have passed and releases locked payments once the
 * 2-day timelock ends, so winners are paid automatically without waiting for
 * a human. Anyone may call the same functions; the keeper receives nothing.
 *
 * Env:
 *   CONTRACT_ADDRESS   pinned Ouroboros contract (required)
 *   RPC_URL            chain RPC (required)
 *   KEEPER_PRIVATE_KEY gas wallet for advance/release txs (not needed for
 *                      --dry-run; use a dedicated low-balance wallet, never
 *                      the treasury or a personal main wallet)
 *   CONFIRM_MAINNET    must be "4663" to run against Robinhood mainnet
 *
 * Usage: node scripts/keeper.mjs [--dry-run]
 * Safe to run repeatedly (cron / GitHub Actions): it only sends a
 * transaction when the contract state says one is due, and re-reads state
 * before each send.
 */
import { ethers } from "ethers";

const DRY_RUN = process.argv.includes("--dry-run");
const PHASES = ["collecting", "proposals", "voting", "timelock", "released", "rolled"];
const ABI = [
  "function loopOf(uint256) view returns (uint256 balance,uint256 eligible,uint256 payout,uint256 participating,uint256 deadline,uint256 proposalCount,uint256 voterCount,uint256 winnerId,uint256 round,uint256 phase,address winner,uint256 releasedAt,uint256 releaseBlock,uint256 snap,uint256 claimablePending)",
  "function advance(uint256)",
  "function releaseLoop(uint256)",
];

function fail(message) {
  console.error(`keeper: ${message}`);
  process.exit(1);
}

const contractAddress = process.env.CONTRACT_ADDRESS;
const rpcUrl = process.env.RPC_URL;
if (!contractAddress || !ethers.isAddress(contractAddress)) {
  fail("CONTRACT_ADDRESS env is missing or not an address.");
}
if (!rpcUrl) fail("RPC_URL env is missing.");
if (!DRY_RUN && !process.env.KEEPER_PRIVATE_KEY) {
  fail("KEEPER_PRIVATE_KEY env is missing (only --dry-run works without it).");
}

const provider = new ethers.JsonRpcProvider(rpcUrl);
const network = await provider.getNetwork();
if (network.chainId === 4663n && process.env.CONFIRM_MAINNET !== "4663") {
  fail("Refusing mainnet (chain 4663). Set CONFIRM_MAINNET=4663 only when you mean it.");
}
console.log(
  `keeper: chain ${network.chainId}, contract ${contractAddress}${DRY_RUN ? " (dry run)" : ""}`,
);

const signer = DRY_RUN ? null : new ethers.Wallet(process.env.KEEPER_PRIVATE_KEY, provider);
if (signer) {
  const balance = await provider.getBalance(signer.address);
  console.log(`keeper: wallet ${signer.address}, balance ${ethers.formatEther(balance)} ETH`);
  if (balance === 0n) fail("Keeper wallet has no ETH for gas.");
}
const contract = new ethers.Contract(contractAddress, ABI, signer ?? provider);

const latest = await provider.getBlock("latest");
const now = BigInt(latest.timestamp);
console.log(`keeper: chain time ${new Date(Number(now) * 1000).toISOString()}`);

let actions = 0;
for (let loopId = 1; loopId <= 20; loopId++) {
  const loop = await contract.loopOf(loopId);
  const phase = Number(loop.phase);
  const deadline = loop.deadline;
  const label = `loop ${loopId} (${PHASES[phase] ?? phase}, balance ${ethers.formatEther(loop.balance)} ETH)`;

  let action = null;
  if ((phase === 1 || phase === 2) && deadline > 0n && now >= deadline) {
    // Proposal window passed (flip to voting) or voting window passed (tally).
    action = "advance";
  } else if (phase === 3 && deadline > 0n && now >= deadline && loop.claimablePending === 0n) {
    action = "releaseLoop";
  }

  if (!action) {
    console.log(`keeper: ${label} — nothing due`);
    continue;
  }
  actions++;
  if (DRY_RUN) {
    console.log(`keeper: ${label} — WOULD call ${action}(${loopId})`);
    continue;
  }
  try {
    // Simulate first so a state change since the read never burns gas.
    await contract[action].staticCall(loopId);
  } catch (error) {
    console.log(`keeper: ${label} — ${action} not callable now (${error.shortMessage ?? error.message}); skipping`);
    continue;
  }
  const tx = await contract[action](loopId);
  console.log(`keeper: ${label} — sent ${action}(${loopId}) tx ${tx.hash}`);
  const receipt = await tx.wait(1);
  console.log(
    `keeper: ${label} — ${action} ${receipt.status === 1 ? "confirmed" : "REVERTED"} in block ${receipt.blockNumber}, gas ${receipt.gasUsed}`,
  );
}
console.log(`keeper: done, ${actions} action(s) ${DRY_RUN ? "identified" : "attempted"}`);

#!/usr/bin/env node
/**
 * Deploy Ouroboros. Ibrahim runs this with his own deployer key in env.
 * Never commit a filled env. Mainnet requires CONFIRM_MAINNET=4663.
 *
 * Env: RPC_URL, DEPLOYER_PRIVATE_KEY, TREASURY, PRICE_FEED, CHAIN_ENV
 */
import { readFile } from "node:fs/promises";
import { ethers } from "ethers";

const env = process.env;
const chainEnv = env.CHAIN_ENV ?? "testnet";
const expectedChainId = chainEnv === "mainnet" ? 4663n : 46630n;

if (chainEnv === "mainnet" && env.CONFIRM_MAINNET !== "4663") {
  console.error("Refusing mainnet deploy. Set CONFIRM_MAINNET=4663 only when you mean it.");
  process.exit(1);
}
for (const key of ["RPC_URL", "DEPLOYER_PRIVATE_KEY", "TREASURY", "PRICE_FEED"]) {
  if (!env[key]) {
    console.error(`Missing env ${key}`);
    process.exit(1);
  }
}

const provider = new ethers.JsonRpcProvider(env.RPC_URL);
const network = await provider.getNetwork();
if (network.chainId !== expectedChainId) {
  console.error(`RPC chain id ${network.chainId} does not match ${chainEnv} (${expectedChainId}).`);
  process.exit(1);
}

const feed = new ethers.Contract(
  env.PRICE_FEED,
  [
    "function decimals() view returns (uint8)",
    "function description() view returns (string)",
    "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
  ],
  provider,
);
const [decimals, description, round] = await Promise.all([
  feed.decimals(),
  feed.description(),
  feed.latestRoundData(),
]);
const answer = round[1];
const updatedAt = Number(round[3]);
const ageSeconds = Math.floor(Date.now() / 1000) - updatedAt;
console.log(`Feed: ${description}, decimals ${decimals}, answer ${answer}, age ${ageSeconds}s`);
if (chainEnv === "mainnet" && !/ETH\s*\/\s*USD/i.test(description)) {
  console.error("Feed description is not ETH/USD. Refusing.");
  process.exit(1);
}
if (answer <= 0n || ageSeconds > 25 * 3600) {
  console.error("Feed answer is invalid or stale (>25h). Refusing.");
  process.exit(1);
}

const artifact = JSON.parse(
  await readFile(new URL("../artifacts/contracts/Ouroboros.sol/Ouroboros.json", import.meta.url), "utf8"),
);
const wallet = new ethers.Wallet(env.DEPLOYER_PRIVATE_KEY, provider);
console.log(`Deployer ${wallet.address} on ${chainEnv} (${expectedChainId})`);
console.log(`Treasury ${env.TREASURY}`);
const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
const contract = await factory.deploy(env.TREASURY, env.PRICE_FEED);
const receipt = await contract.deploymentTransaction().wait(2);
const address = await contract.getAddress();
console.log(`\nOuroboros deployed: ${address}`);
console.log(`Deploy block: ${receipt.blockNumber}`);
console.log("\nPin these in production env:");
console.log(`VITE_CHAIN_ENV=${chainEnv}`);
console.log(`VITE_CONTRACT_ADDRESS=${address}`);
console.log(`VITE_DEPLOY_BLOCK=${receipt.blockNumber}`);
console.log(`CHAIN_ID=${expectedChainId}`);
console.log(`CONTRACT_ADDRESS=${address}`);
console.log(`DEPLOY_BLOCK=${receipt.blockNumber}`);

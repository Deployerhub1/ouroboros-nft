#!/usr/bin/env node
/**
 * Testnet rehearsal deploy: MockPriceFeed + Ouroboros in one run.
 * Ibrahim runs this with his own testnet deployer key in env. Testnet only —
 * refuses any chain other than 46630. Never commit a filled env.
 *
 * Env: DEPLOYER_PRIVATE_KEY, TREASURY (defaults to collection wallet),
 *      RPC_URL (defaults to Robinhood testnet public RPC),
 *      MOCK_ETH_USD (defaults to 3000)
 * Run `npm run compile:contract` first.
 */
import { readFile } from "node:fs/promises";
import { ethers } from "ethers";

const RPC = process.env.RPC_URL ?? "https://rpc.testnet.chain.robinhood.com/rpc";
const TREASURY = process.env.TREASURY ?? "0xA2E54124772F858196B334e9E7080Cdf4b602Cb1";
if (!process.env.DEPLOYER_PRIVATE_KEY) {
  console.error("Missing DEPLOYER_PRIVATE_KEY (testnet-only wallet).");
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(RPC);
const network = await provider.getNetwork();
if (network.chainId !== 46630n) {
  console.error(`Refusing: chain ${network.chainId} is not Robinhood testnet (46630).`);
  process.exit(1);
}
const wallet = new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider);
const balance = await provider.getBalance(wallet.address);
console.log(`Deployer ${wallet.address} balance ${ethers.formatEther(balance)} test ETH`);
if (balance === 0n) {
  console.error("Deployer has no test ETH. Claim from https://faucet.testnet.chain.robinhood.com/");
  process.exit(1);
}

async function artifact(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
}
const mockArt = await artifact("../artifacts/contracts/mocks/MockPriceFeed.sol/MockPriceFeed.json");
const ouroArt = await artifact("../artifacts/contracts/Ouroboros.sol/Ouroboros.json");

const ethUsd = BigInt(process.env.MOCK_ETH_USD ?? "3000");
const mock = await new ethers.ContractFactory(mockArt.abi, mockArt.bytecode, wallet).deploy(
  8,
  ethUsd * 100_000_000n,
);
await mock.waitForDeployment();
const feed = await mock.getAddress();
console.log(`MockPriceFeed (${ethUsd} USD/ETH): ${feed}`);

const ouro = await new ethers.ContractFactory(ouroArt.abi, ouroArt.bytecode, wallet).deploy(TREASURY, feed);
const receipt = await ouro.deploymentTransaction().wait(2);
const address = await ouro.getAddress();
console.log(`\nOuroboros testnet: ${address}`);
console.log(`Deploy block: ${receipt.blockNumber}`);
console.log(`Treasury: ${TREASURY}`);
console.log("\nSend these to Scop to pin + redeploy:");
console.log(`VITE_CONTRACT_ADDRESS=${address}`);
console.log(`VITE_DEPLOY_BLOCK=${receipt.blockNumber}`);

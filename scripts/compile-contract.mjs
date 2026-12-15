#!/usr/bin/env node
/**
 * Regenerate src/lib/ouroboros/chain-artifact.ts from the Hardhat artifact
 * for contracts/Ouroboros.sol. Run via `npm run compile:contract`
 * (hardhat compile first, then this script). Do not edit the output by hand.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak_256 } from "@noble/hashes/sha3.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const artifactPath = join(root, "artifacts/contracts/Ouroboros.sol/Ouroboros.json");
const outPath = join(root, "src/lib/ouroboros/chain-artifact.ts");

const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
if (!artifact.bytecode || artifact.bytecode === "0x") {
  throw new Error("Artifact has no creation bytecode; run hardhat compile first.");
}

const hashHex = (text) =>
  "0x" + [...keccak_256(new TextEncoder().encode(text))].map((b) => b.toString(16).padStart(2, "0")).join("");
const selector = (signature) => hashHex(signature).slice(0, 10);

const abiSignatures = new Set(
  artifact.abi
    .filter((entry) => entry.type === "function" || entry.type === "event")
    .map((entry) => `${entry.name}(${entry.inputs.map((i) => i.type).join(",")})`),
);

const SELECTORS = {
  MINT_SELECTOR: "mint(uint64)",
  HEAD_SELECTOR: "head()",
  QUOTE_TOLL_SELECTOR: "quoteToll()",
  TOLL_CENTS_SELECTOR: "tollCents(uint256,uint256)",
  PROPOSE_SELECTOR: "propose(uint256,address,uint8,string,string,string)",
  ACCEPT_SELECTOR: "acceptProposal(uint256,uint256)",
  VOTE_SELECTOR: "vote(uint256,uint256)",
  ADVANCE_SELECTOR: "advance(uint256)",
  RELEASE_SELECTOR: "releaseLoop(uint256)",
  LOOP_OF_SELECTOR: "loopOf(uint256)",
  PROPOSAL_OF_SELECTOR: "proposalOf(uint256,uint256)",
  WEIGHT_OF_SELECTOR: "weightOf(uint256,address)",
  VOTER_CAST_SELECTOR: "voterCast(uint256,address)",
  HAS_PROPOSED_SELECTOR: "hasProposed(uint256,address)",
  ROUND_VOTES_SELECTOR: "roundVotes(uint256,uint16,uint256)",
  STRANDED_SELECTOR: "stranded()",
  CLAIMABLE_SELECTOR: "claimable(address)",
  TOTAL_CLAIMABLE_SELECTOR: "totalClaimable()",
  REVEALED_SELECTOR: "revealed()",
  WITHDRAW_CLAIM_SELECTOR: "withdrawClaim()",
  TOKEN_URI_SELECTOR: "tokenURI(uint256)",
  OWNER_OF_SELECTOR: "ownerOf(uint256)",
  DISCOVERER_OF_SELECTOR: "discovererOf(uint256)",
  GOVERNED_SELECTOR: "governed()",
};

const TOPICS = {
  SEAL_MINTED_TOPIC: "SealMinted(uint256,address,bytes32,uint64,uint256,uint256)",
  LOOP_RELEASED_TOPIC: "LoopReleased(uint256,address,uint256,address,uint256)",
  LOOP_CLAIMABLE_TOPIC: "LoopClaimable(uint256,address,uint256)",
};

for (const signature of [...Object.values(SELECTORS), ...Object.values(TOPICS)]) {
  if (!abiSignatures.has(signature)) {
    throw new Error(`Signature ${signature} not found in Ouroboros ABI`);
  }
}

const lines = [
  "// Generated from contracts/Ouroboros.sol by scripts/compile-contract.mjs.",
  "// Do not edit by hand. Regenerate with: npm run compile:contract",
  `export const CREATION_BYTECODE = "${artifact.bytecode}";`,
  `export const RUNTIME_BYTECODE = "${artifact.deployedBytecode}";`,
  ...Object.entries(SELECTORS).map(
    ([name, signature]) => `export const ${name} = "${selector(signature)}" as const;`,
  ),
  ...Object.entries(TOPICS).map(
    ([name, signature]) => `export const ${name} = "${hashHex(signature)}" as const;`,
  ),
  "",
];

writeFileSync(outPath, lines.join("\n"));
const runtimeBytes = (artifact.deployedBytecode.length - 2) / 2;
console.log(`Wrote ${outPath} (runtime ${runtimeBytes} bytes)`);

// Live testnet feature test. Key via BURNER_PK env only, never stored.
import { ethers } from "ethers";
import { derive, generationOf, meetsDifficulty, randomOrigin } from "../src/lib/ouroboros/protocol.ts";

const ADDR = "0x765A8C8FF18661285a47AD18b4fF9379FDd7FB2A";
const TREASURY = "0xA2E54124772F858196B334e9E7080Cdf4b602Cb1";
const provider = new ethers.JsonRpcProvider("https://rpc.testnet.chain.robinhood.com/rpc");
const wallet = new ethers.Wallet(process.env.BURNER_PK!, provider);
const abi = [
  "function head() view returns (uint256,bytes32,uint256,uint256)",
  "function quoteToll() view returns (uint256,uint256,uint256,uint256)",
  "function mint(uint64 nonce) payable",
  "function ownerOf(uint256) view returns (address)",
  "function discovererOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function revealed() view returns (bool)",
  "function weightOf(uint256,address) view returns (uint256)",
  "function loopVault() view returns (uint256)",
  "function totalClaimable() view returns (uint256)",
  "function claimable(address) view returns (uint256)",
  "function transferFrom(address,address,uint256)",
  "function approve(address,uint256)",
  "function getApproved(uint256) view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function supportsInterface(bytes4) view returns (bool)",
  "function loopOf(uint256) view returns (uint8,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256)",
  "event SealMinted(uint256 indexed tokenId,address indexed finder,uint64 nonce,bytes32 dna,uint256 loopWei,uint256 devWei)",
];
const c = new ethers.Contract(ADDR, abi, wallet);
const fmt = (x: bigint) => ethers.formatEther(x);
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  ok ? pass++ : fail++;
};

console.log("deployer", wallet.address, "balance", fmt(await provider.getBalance(wallet.address)), "test ETH");
const treasuryBefore = await provider.getBalance(TREASURY);
const TARGET = 25; // seals 1..25: 20 free + 5 paid
for (;;) {
  const [nextId, challenge, motes] = await c.head();
  const tokenId = Number(nextId);
  if (tokenId > TARGET) break;
  const bits = Math.ceil(Number(motes) / 8);
  const [cents, wei] = await c.quoteToll();
  let nonce = BigInt(randomOrigin());
  const t0 = Date.now();
  for (;;) {
    const p = derive(challenge, tokenId, generationOf(tokenId), nonce);
    if (meetsDifficulty(p.echo, bits)) break;
    nonce++;
  }
  const tx = await c.mint(nonce, { value: wei, gasLimit: 450_000 });
  const rc = await tx.wait(1);
  console.log(`seal ${tokenId}: ${bits} bits, price ${cents}c (${fmt(wei)} ETH), search ${Date.now() - t0}ms, gas ${rc.gasUsed}, tx ${rc.hash}`);
}
const [nextId] = await c.head();
check("minted through seal 25", Number(nextId) === 26, `next=${nextId}`);
check("balanceOf burner = 25", (await c.balanceOf(wallet.address)) === 25n);
check("ownerOf(1) = burner", (await c.ownerOf(1)) === wallet.address);
check("discovererOf(1) = burner", (await c.discovererOf(1)) === wallet.address);
const uri = await c.tokenURI(1);
const meta = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
check("tokenURI covered metadata", meta.name === "Ouroboros #1" && JSON.stringify(meta).includes("Covered"), meta.name);
check("revealed() false before mint-out", (await c.revealed()) === false);
check("ERC721 interface", await c.supportsInterface("0x80ac58cd"));
check("ERC721Metadata interface", await c.supportsInterface("0x5b5e139f"));
const w = await c.weightOf(1, wallet.address);
check("loop 1 voting weight > 0 (paid seals)", w > 0n, `${fmt(w)} ETH weight`);
const vault = await c.loopVault();
check("loopVault holds 40% share", vault > 0n, `${fmt(vault)} ETH`);
const contractBal = await provider.getBalance(ADDR);
const claimable = await c.totalClaimable();
check("solvency balance >= vault + claimable", contractBal >= vault + claimable, `bal ${fmt(contractBal)}`);
const treasuryAfter = await provider.getBalance(TREASURY);
check("treasury received 60% share", treasuryAfter > treasuryBefore, `+${fmt(treasuryAfter - treasuryBefore)} ETH`);
const loop = await c.loopOf(1);
check("loopOf(1) collecting with balance", Number(loop[0]) === 0 && loop[2] > 0n, `phase ${loop[0]} balance ${fmt(loop[2])}`);
// approve + transfer seal 25 to treasury address (test only), discoverer unchanged
await (await c.approve(TREASURY, 25)).wait(1);
check("approve/getApproved", (await c.getApproved(25)) === TREASURY);
await (await c.transferFrom(wallet.address, TREASURY, 25)).wait(1);
check("transferFrom owner moved", (await c.ownerOf(25)) === TREASURY);
check("discoverer unchanged after transfer", (await c.discovererOf(25)) === wallet.address);
check("weight unchanged after transfer", (await c.weightOf(1, wallet.address)) === w);
// underpay must revert on next paid seal
const [, challenge2, motes2] = await c.head();
const bits2 = Math.ceil(Number(motes2) / 8);
let n2 = BigInt(randomOrigin());
for (;;) { const p = derive(challenge2, 26, generationOf(26), n2); if (meetsDifficulty(p.echo, bits2)) break; n2++; }
let reverted = false;
try { await c.mint.staticCall(n2, { value: 0n }); } catch { reverted = true; }
check("paid seal with 0 value reverts", reverted);
console.log(`\n${pass} passed, ${fail} failed. Burner balance left ${fmt(await provider.getBalance(wallet.address))} test ETH`);

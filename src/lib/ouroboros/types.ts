import type { Hex } from "./protocol.ts";

export type TollStatus = "due" | "submitted" | "settled";

/**
 * One minted seal, as recorded from the pinned contract's SealMinted event.
 * Wei fields are chain truth. `tollCents` is recomputed from the wick state
 * reconstructed at sync time (display only; the contract enforces payment).
 * Local search fields (scanOrigin/localAttempts/elapsedMs/commitment) are
 * only known for mints made through this site; direct contract mints carry
 * zeroes there.
 */
export type Discovery = {
  tokenId: number;
  generation: number;
  difficulty: number;
  nonce: string;
  scanOrigin: string;
  embryo: Hex;
  dna: Hex;
  echo: Hex;
  challenge: Hex;
  extraZeros: number;
  localAttempts: number;
  elapsedMs: number;
  commitment: Hex;
  finder: Hex;
  claimedAt: number;
  tollCents: number;
  /** Required toll in wei (loopWei + devWei from the event). */
  tollWei: string;
  /** Display-only legacy field; the server no longer prices ETH. Always "0". */
  ethUsd: string;
  tollStatus: TollStatus;
  txHash: string | null;
  /** Loop share of the toll, from the SealMinted event. */
  loopWei?: string;
  /** Collection-wallet share of the toll, from the SealMinted event. */
  devWei?: string;
  blockNumber?: number | null;
  contractAddress?: Hex | null;
};

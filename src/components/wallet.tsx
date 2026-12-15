import { useEffect } from "react";
import { create } from "zustand";
import { buttonClass } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatEthWei, shortHex } from "@/lib/ouroboros/format";
import { normalizeAddress, type Hex } from "@/lib/ouroboros/protocol";
import {
  IS_MAINNET,
  NETWORK_LABEL,
  ROBINHOOD,
  SETTLEMENT_CHAIN_ID,
} from "@/lib/ouroboros/wick";

type EthereumProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
};

type WalletStore = {
  phase: "pending" | "absent" | "ready";
  address: Hex | null;
  chainId: number | null;
  balanceWei: bigint | null;
  note: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  switchChain: () => Promise<void>;
  refresh: () => Promise<void>;
};

const WALLET_OFF = "ouroboros-wallet-off";

function walletHeldOff(): boolean {
  try {
    return sessionStorage.getItem(WALLET_OFF) === "1";
  } catch {
    return false;
  }
}

function setWalletOff(off: boolean) {
  try {
    if (off) sessionStorage.setItem(WALLET_OFF, "1");
    else sessionStorage.removeItem(WALLET_OFF);
  } catch {
    /* private mode */
  }
}

function provider(): EthereumProvider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as unknown as { ethereum?: EthereumProvider }).ethereum;
  return eth ?? null;
}

function parseChainId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function readSession(eth: EthereumProvider) {
  const accounts = (await eth.request({ method: "eth_accounts" })) as string[];
  const chain = parseChainId(await eth.request({ method: "eth_chainId" }));
  const address = accounts[0] ? normalizeAddress(accounts[0]) : null;
  let balanceWei: bigint | null = null;
  if (address && chain === SETTLEMENT_CHAIN_ID) {
    try {
      const raw = (await eth.request({
        method: "eth_getBalance",
        params: [address, "latest"],
      })) as string;
      balanceWei = BigInt(raw);
    } catch {
      balanceWei = null;
    }
  }
  return { address, chainId: chain, balanceWei };
}

/**
 * Send a transaction to the pinned contract. Chain and account are
 * re-read from the wallet immediately before sending — cached UI state
 * is never trusted with real ETH.
 */
export async function sendChainTransaction(args: {
  from: Hex;
  to: Hex;
  data: Hex;
  valueWei: string;
  gasLimit?: number;
}): Promise<string> {
  const eth = provider();
  if (!eth) throw new Error("No wallet in this browser. Install a wallet, then connect.");
  let amount: bigint;
  try {
    amount = BigInt(args.valueWei);
  } catch {
    throw new Error("The mint price could not be read. Nothing was sent.");
  }
  if (amount < 0n) throw new Error("The mint price could not be read. Nothing was sent.");

  const [chainRaw, accountsRaw] = await Promise.all([
    eth.request({ method: "eth_chainId" }),
    eth.request({ method: "eth_accounts" }),
  ]);
  const chain = parseChainId(chainRaw);
  if (chain !== SETTLEMENT_CHAIN_ID) {
    throw new Error(
      `Your wallet is on the wrong network. Switch to ${ROBINHOOD.chainName} first. Nothing was sent.`,
    );
  }
  const accounts = accountsRaw as string[];
  const active = accounts[0] ? normalizeAddress(accounts[0]) : null;
  if (!active || active !== args.from.toLowerCase()) {
    throw new Error(
      "The active wallet account changed. Reconnect the wallet you searched with. Nothing was sent.",
    );
  }

  let hash: unknown;
  try {
    hash = await eth.request({
      method: "eth_sendTransaction",
      params: [
        {
          from: args.from,
          to: args.to,
          data: args.data,
          value: `0x${amount.toString(16)}`,
          ...(args.gasLimit ? { gas: `0x${args.gasLimit.toString(16)}` } : {}),
        },
      ],
    });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code === 4001) {
      throw new Error("You closed the wallet. Nothing was sent and nothing was charged.");
    }
    throw new Error(
      "The wallet did not send the transaction. Check your ETH balance for price + gas, then try again.",
    );
  }
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    throw new Error("The wallet did not return a transaction hash.");
  }
  return hash;
}

export const useWallet = create<WalletStore>((set, get) => ({
  phase: "pending",
  address: null,
  chainId: null,
  balanceWei: null,
  note: null,
  refresh: async () => {
    const eth = provider();
    if (walletHeldOff()) {
      set({ phase: eth ? "ready" : "absent", address: null, chainId: null, balanceWei: null });
      return;
    }
    if (!eth) {
      set({ phase: "absent", address: null, chainId: null, balanceWei: null });
      return;
    }
    try {
      const session = await readSession(eth);
      set({ phase: "ready", ...session, note: null });
    } catch {
      set({ phase: "ready", address: null, chainId: null, balanceWei: null });
    }
  },
  connect: async () => {
    const eth = provider();
    if (!eth) {
      set({
        phase: "absent",
        note: "No wallet found in this browser. Open this page in your wallet's browser, or install a wallet extension.",
      });
      return;
    }
    setWalletOff(false);
    try {
      await eth.request({ method: "eth_requestAccounts" });
      await get().refresh();
      const { address, chainId } = get();
      if (address && chainId !== SETTLEMENT_CHAIN_ID) {
        await get().switchChain();
      }
    } catch {
      set({ note: "Wallet request declined. Nothing was connected." });
    }
  },
  disconnect: async () => {
    setWalletOff(true);
    const eth = provider();
    if (eth) {
      try {
        await eth.request({
          method: "wallet_revokePermissions",
          params: [{ eth_accounts: {} }],
        });
      } catch {
        /* some wallets cannot revoke */
      }
    }
    set({
      phase: eth ? "ready" : "absent",
      address: null,
      chainId: null,
      balanceWei: null,
      note: null,
    });
  },
  switchChain: async () => {
    const eth = provider();
    if (!eth) return;
    try {
      await eth.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ROBINHOOD.chainIdHex }],
      });
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code === 4902) {
        try {
          await eth.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: ROBINHOOD.chainIdHex,
                chainName: ROBINHOOD.chainName,
                nativeCurrency: ROBINHOOD.nativeCurrency,
                rpcUrls: [ROBINHOOD.rpcUrls[0]],
                blockExplorerUrls: [ROBINHOOD.blockExplorerUrls[0]],
              },
            ],
          });
        } catch {
          set({ note: `The wallet did not add ${ROBINHOOD.chainName}.` });
          return;
        }
      } else {
        set({ note: "The wallet stayed on the current network. Nothing was sent." });
        return;
      }
    }
    await get().refresh();
  },
}));

/** Persistent network signal: mainnet real-money vs testnet rehearsal. */
export function NetworkPill({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex min-h-8 items-center gap-2 border px-2.5 font-mono text-[11px] uppercase tracking-widest",
        IS_MAINNET ? "border-gold text-gold" : "border-line text-muted",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("h-2 w-2 rounded-full", IS_MAINNET ? "bg-gold" : "bg-verde")}
      />
      {NETWORK_LABEL}
    </span>
  );
}

export function WalletPill() {
  const phase = useWallet((s) => s.phase);
  const address = useWallet((s) => s.address);
  const chainId = useWallet((s) => s.chainId);
  const balanceWei = useWallet((s) => s.balanceWei);
  const note = useWallet((s) => s.note);
  const connect = useWallet((s) => s.connect);
  const disconnect = useWallet((s) => s.disconnect);
  const switchChain = useWallet((s) => s.switchChain);
  const refresh = useWallet((s) => s.refresh);

  useEffect(() => {
    void refresh();
    const eth = provider();
    if (!eth?.on) return;
    const onChange = () => void refresh();
    eth.on("accountsChanged", onChange);
    eth.on("chainChanged", onChange);
    return () => {
      eth.removeListener?.("accountsChanged", onChange);
      eth.removeListener?.("chainChanged", onChange);
    };
  }, [refresh]);

  const wrong = phase === "ready" && address !== null && chainId !== SETTLEMENT_CHAIN_ID;

  return (
    <div className="flex flex-col items-stretch gap-1 sm:items-end">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {phase === "pending" ? (
          <span className="inline-flex min-h-11 items-center font-mono text-xs text-muted">
            Wallet…
          </span>
        ) : null}
        {phase === "absent" || (phase === "ready" && address === null) ? (
          <button type="button" className={buttonClass("primary")} onClick={() => void connect()}>
            Connect wallet
          </button>
        ) : null}
        {phase === "ready" && address && wrong ? (
          <>
            <button type="button" className={buttonClass("danger")} onClick={() => void switchChain()}>
              Switch to {ROBINHOOD.chainName}
            </button>
            <button type="button" className={buttonClass("ghost")} onClick={() => void disconnect()}>
              Disconnect
            </button>
          </>
        ) : null}
        {phase === "ready" && address && !wrong ? (
          <>
            <div className="inline-flex min-h-11 items-center gap-3 border border-line px-3">
              <span className="font-mono text-xs text-bone">{shortHex(address, 4, 4)}</span>
              <span className="font-mono text-xs tabular-nums text-muted">
                {balanceWei === null ? "—" : `${formatEthWei(balanceWei.toString())} ETH`}
              </span>
            </div>
            <button type="button" className={buttonClass("ghost")} onClick={() => void disconnect()}>
              Disconnect
            </button>
          </>
        ) : null}
      </div>
      {note ? (
        <p role="status" className="max-w-xs text-right text-xs text-gold">
          {note}
        </p>
      ) : null}
    </div>
  );
}

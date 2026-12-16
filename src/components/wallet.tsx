import { useEffect, useRef } from "react";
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
  providers?: EthereumProvider[];
  isMetaMask?: boolean;
  isOkxWallet?: boolean;
  isOKExWallet?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  isPhantom?: boolean;
  isTrust?: boolean;
  isTrustWallet?: boolean;
  isBraveWallet?: boolean;
};

export type WalletChoice = {
  id: string;
  name: string;
  rdns?: string;
  icon?: string;
  provider: EthereumProvider;
};

type WalletStore = {
  phase: "pending" | "absent" | "ready";
  address: Hex | null;
  chainId: number | null;
  balanceWei: bigint | null;
  note: string | null;
  pickerOpen: boolean;
  availableWallets: WalletChoice[];
  connectingWalletId: string | null;
  openPicker: () => void;
  closePicker: () => void;
  connectWith: (id: string) => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  switchChain: () => Promise<void>;
  refresh: () => Promise<void>;
};

const WALLET_OFF = "ouroboros-wallet-off";

/** Some installed providers never answer; never let one hang the UI. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("Wallet timed out");
      err.name = "WalletTimeout";
      reject(err);
    }, ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}
const isTimeout = (e: unknown) => (e as Error)?.name === "WalletTimeout";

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

type AnnouncedWallet = {
  info: { uuid: string; name: string; rdns?: string; icon?: string };
  provider: EthereumProvider;
};

// Several wallet extensions can be installed at once (MetaMask, OKX, Rabby…)
// and window.ethereum may point at one that is not connected. EIP-6963 lets
// each wallet announce itself so we can find the one actually connected.
const announced = new Map<string, AnnouncedWallet>();
const listened = new Set<EthereumProvider>();
let chosen: EthereumProvider | null = null;
let discoveryStarted = false;
let discoveryDispatched = false;
let onProviderChange: () => void = () => {};
let connecting = false;

function attachListeners(eth: EthereumProvider) {
  if (!eth.on || listened.has(eth)) return;
  listened.add(eth);
  const handler = () => onProviderChange();
  eth.on("accountsChanged", handler);
  eth.on("chainChanged", handler);
}

function ensureDiscovery() {
  if (typeof window === "undefined") return;
  if (!discoveryStarted) {
    discoveryStarted = true;
    window.addEventListener("eip6963:announceProvider", (event) => {
      const detail = (event as CustomEvent<AnnouncedWallet>).detail;
      if (!detail?.provider || !detail.info?.uuid) return;
      const isNew = !announced.has(detail.info.uuid);
      announced.set(detail.info.uuid, detail);
      attachListeners(detail.provider);
      if (isNew) onProviderChange();
    });
  }
  // Dispatch once only: dispatching on every refresh re-triggers announce
  // handlers, which refresh again — an infinite loop that freezes the page.
  if (!discoveryDispatched) {
    discoveryDispatched = true;
    window.dispatchEvent(new Event("eip6963:requestProvider"));
  }
}

const PREFERENCE = ["metamask", "rabby", "okx", "coinbase", "phantom", "trust"];

function preferenceRank(w: AnnouncedWallet): number {
  const hay = `${w.info.rdns ?? ""} ${w.info.name}`.toLowerCase();
  const i = PREFERENCE.findIndex((p) => hay.includes(p));
  return i === -1 ? PREFERENCE.length : i;
}

function candidates(): EthereumProvider[] {
  ensureDiscovery();
  const list: EthereumProvider[] = [];
  const seen = new Set<EthereumProvider>();
  const push = (eth: EthereumProvider | null | undefined) => {
    if (eth && !seen.has(eth)) {
      seen.add(eth);
      list.push(eth);
      attachListeners(eth);
    }
  };
  push(chosen);
  [...announced.values()]
    .sort((a, b) => preferenceRank(a) - preferenceRank(b))
    .forEach((w) => push(w.provider));
  if (typeof window !== "undefined") {
    const eth = (
      window as unknown as {
        ethereum?: EthereumProvider & { providers?: EthereumProvider[] };
      }
    ).ethereum;
    eth?.providers?.forEach(push);
    // OKX injects its own provider object alongside window.ethereum.
    push((window as unknown as { okxwallet?: EthereumProvider }).okxwallet);
    push(eth);
  }
  return list;
}

function provider(): EthereumProvider | null {
  return candidates()[0] ?? null;
}

function legacyName(eth: EthereumProvider): string {
  // Specific wallets first: several set isMetaMask for compatibility.
  if (eth.isRabby) return "Rabby";
  if (eth.isOkxWallet || eth.isOKExWallet) return "OKX Wallet";
  if (eth.isCoinbaseWallet) return "Coinbase Wallet";
  if (eth.isPhantom) return "Phantom";
  if (eth.isTrust || eth.isTrustWallet) return "Trust Wallet";
  if (eth.isBraveWallet) return "Brave Wallet";
  if (eth.isMetaMask) return "MetaMask";
  return "Browser wallet";
}

/** Every wallet the user can pick from, deduped by provider object. */
function listWallets(): WalletChoice[] {
  ensureDiscovery();
  const list: WalletChoice[] = [];
  const seen = new Set<EthereumProvider>();
  const push = (choice: WalletChoice) => {
    if (seen.has(choice.provider)) return;
    seen.add(choice.provider);
    attachListeners(choice.provider);
    list.push(choice);
  };
  [...announced.values()]
    .sort((a, b) => preferenceRank(a) - preferenceRank(b))
    .forEach((w) =>
      push({ id: w.info.uuid, name: w.info.name, rdns: w.info.rdns, icon: w.info.icon, provider: w.provider }),
    );
  if (typeof window !== "undefined") {
    const w = window as unknown as {
      ethereum?: EthereumProvider;
      okxwallet?: EthereumProvider;
    };
    if (w.okxwallet) push({ id: "okxwallet", name: "OKX Wallet", provider: w.okxwallet });
    w.ethereum?.providers?.forEach((eth, i) =>
      push({ id: `legacy-${i}-${legacyName(eth)}`, name: legacyName(eth), provider: eth }),
    );
    if (w.ethereum)
      push({ id: "legacy-ethereum", name: legacyName(w.ethereum), provider: w.ethereum });
  }
  return list;
}

/** Find a wallet that already has an account connected to this site. */
async function pickAuthorized(): Promise<{
  eth: EthereumProvider;
  accounts: string[];
} | null> {
  const list = candidates();
  const results = await Promise.all(
    list.map(async (eth) => {
      try {
        const accounts = (await withTimeout(
          eth.request({ method: "eth_accounts" }), 2500,
        )) as string[];
        return accounts?.[0] ? { eth, accounts } : null;
      } catch {
        return null; /* locked, not ready, or hanging — skip it */
      }
    }),
  );
  const found = results.find((r) => r !== null) ?? null;
  if (found) chosen = found.eth;
  return found;
}

function parseChainId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function readSession(eth: EthereumProvider, known?: string[]) {
  const accounts = known ?? ((await withTimeout(eth.request({ method: "eth_accounts" }), 2500)) as string[]);
  const chain = parseChainId(await withTimeout(eth.request({ method: "eth_chainId" }), 4000).catch(() => null));
  const address = accounts[0] ? normalizeAddress(accounts[0]) : null;
  let balanceWei: bigint | null = null;
  if (address && chain === SETTLEMENT_CHAIN_ID) {
    try {
      const raw = (await withTimeout(eth.request({
        method: "eth_getBalance",
        params: [address, "latest"],
      }), 4000)) as string;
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
 * is never trusted with funds.
 */
export async function sendChainTransaction(args: {
  from: Hex;
  to: Hex;
  data: Hex;
  valueWei: string;
  gasLimit?: number;
}): Promise<string> {
  let eth = provider();
  if (!eth) throw new Error("No wallet in this browser. Install a wallet, then connect.");
  // Use the wallet that actually holds the sending account.
  for (const candidate of candidates()) {
    try {
      const accs = (await withTimeout(candidate.request({ method: "eth_accounts" }), 2500)) as string[];
      if (accs?.[0] && normalizeAddress(accs[0]) === args.from.toLowerCase()) {
        eth = candidate;
        chosen = candidate;
        break;
      }
    } catch {
      /* try next wallet */
    }
  }
  let amount: bigint;
  try {
    amount = BigInt(args.valueWei);
  } catch {
    throw new Error("The mint price could not be read. Nothing was sent.");
  }
  if (amount < 0n) throw new Error("The mint price could not be read. Nothing was sent.");

  const [chainRaw, accountsRaw] = await Promise.all([
    withTimeout(eth.request({ method: "eth_chainId" }), 4000),
    withTimeout(eth.request({ method: "eth_accounts" }), 4000),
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
  pickerOpen: false,
  availableWallets: [],
  connectingWalletId: null,
  openPicker: () => {
    set({ pickerOpen: true, availableWallets: listWallets(), note: null });
  },
  closePicker: () => set({ pickerOpen: false }),
  refresh: async () => {
    set({ availableWallets: listWallets() });
    const any = provider();
    if (walletHeldOff()) {
      set({ phase: any ? "ready" : "absent", address: null, chainId: null, balanceWei: null });
      return;
    }
    if (!any) {
      set({ phase: "absent", address: null, chainId: null, balanceWei: null });
      return;
    }
    const work = (async () => {
      const found = await pickAuthorized();
      if (!found) {
        set({ phase: "ready", address: null, chainId: null, balanceWei: null });
        return;
      }
      const session = await readSession(found.eth, found.accounts);
      set({ phase: "ready", ...session, note: null });
    })();
    try {
      await withTimeout(work, 3000);
    } catch {
      // A provider is hanging — settle as ready-but-not-connected so the
      // Connect button shows instead of "Wallet…" forever.
      if (get().phase === "pending") {
        set({ phase: "ready", address: null, chainId: null, balanceWei: null });
      }
    }
  },
  connectWith: async (id: string) => {
    if (connecting) return;
    const choice =
      get().availableWallets.find((w) => w.id === id) ??
      listWallets().find((w) => w.id === id);
    if (!choice) {
      set({ availableWallets: listWallets(), note: "That wallet is no longer available. Pick another." });
      return;
    }
    connecting = true;
    setWalletOff(false);
    set({ phase: "ready", connectingWalletId: id, note: "Check your wallet popup…" });
    try {
      const accounts = (await withTimeout(
        choice.provider.request({ method: "eth_requestAccounts" }), 60000,
      )) as string[];
      if (!accounts?.[0]) {
        set({ note: "Wallet request declined. Nothing was connected." });
        return;
      }
      chosen = choice.provider;
      const session = await readSession(choice.provider, accounts);
      set({ phase: "ready", ...session, pickerOpen: false, note: null });
      if (session.address && session.chainId !== SETTLEMENT_CHAIN_ID) {
        await get().switchChain();
      }
    } catch (e) {
      set({
        note: isTimeout(e)
          ? "Your wallet didn't respond. Unlock it, then tap Connect again."
          : "Wallet request declined. Nothing was connected.",
      });
    } finally {
      connecting = false;
      set({ connectingWalletId: null });
    }
  },
  // Every Connect button opens the picker so the user chooses the wallet;
  // it never silently reuses a previously connected one.
  connect: async () => {
    get().openPicker();
  },
  disconnect: async () => {
    setWalletOff(true);
    const eth = chosen ?? provider();
    chosen = null;
    if (eth) {
      try {
        await withTimeout(eth.request({
          method: "wallet_revokePermissions",
          params: [{ eth_accounts: {} }],
        }), 4000);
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
      pickerOpen: false,
      availableWallets: listWallets(),
    });
  },
  switchChain: async () => {
    const eth = provider();
    if (!eth) return;
    try {
      await withTimeout(eth.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ROBINHOOD.chainIdHex }],
      }), 60000);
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

/** Modal listing every detected wallet; user picks which one connects. */
export function WalletPicker() {
  const pickerOpen = useWallet((s) => s.pickerOpen);
  const availableWallets = useWallet((s) => s.availableWallets);
  const connectingWalletId = useWallet((s) => s.connectingWalletId);
  const note = useWallet((s) => s.note);
  const closePicker = useWallet((s) => s.closePicker);
  const connectWith = useWallet((s) => s.connectWith);
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (pickerOpen && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute("open", "");
      }
    }
    if (!pickerOpen && dialog.open) dialog.close();
  }, [pickerOpen]);

  if (!pickerOpen) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby="wallet-picker-title"
      onCancel={(event) => {
        event.preventDefault();
        closePicker();
      }}
      onClick={(event) => {
        if (event.target === ref.current) closePicker();
      }}
      className="m-auto w-[min(92vw,26rem)] border border-line bg-surface p-0 text-bone backdrop:bg-black/70"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id="wallet-picker-title" className="font-display text-2xl text-bone">
            Choose your wallet
          </h2>
          <button
            type="button"
            aria-label="Close"
            className="min-h-11 px-2 font-mono text-sm text-muted hover:text-bone"
            onClick={closePicker}
          >
            ✕
          </button>
        </div>
        {availableWallets.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            No wallet found in this browser. Open this page in your wallet's
            browser, or install a wallet extension.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-line border border-line">
            {availableWallets.map((wallet) => (
              <li key={wallet.id}>
                <button
                  type="button"
                  disabled={connectingWalletId !== null}
                  onClick={() => void connectWith(wallet.id)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 text-left transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {wallet.icon ? (
                    <img src={wallet.icon} alt="" className="h-7 w-7 shrink-0" />
                  ) : (
                    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-gold" />
                  )}
                  <span className="flex-1 text-sm font-medium text-bone">{wallet.name}</span>
                  <span className="font-mono text-xs uppercase tracking-widest text-gold">
                    {connectingWalletId === wallet.id ? "Waiting…" : "Connect"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {note ? (
          <p role="status" className="mt-4 text-sm text-gold">
            {note}
          </p>
        ) : null}
      </div>
    </dialog>
  );
}

export function WalletPill() {
  const phase = useWallet((s) => s.phase);
  const address = useWallet((s) => s.address);
  const chainId = useWallet((s) => s.chainId);
  const balanceWei = useWallet((s) => s.balanceWei);
  const note = useWallet((s) => s.note);
  const openPicker = useWallet((s) => s.openPicker);
  const disconnect = useWallet((s) => s.disconnect);
  const switchChain = useWallet((s) => s.switchChain);
  const refresh = useWallet((s) => s.refresh);

  useEffect(() => {
    onProviderChange = () => void refresh();
    void refresh();
    // Extensions can inject late — keep looking for a few seconds.
    const timers = [300, 800, 1500, 3000].map((ms) =>
      window.setTimeout(() => void refresh(), ms),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [refresh]);

  const wrong = phase === "ready" && address !== null && chainId !== SETTLEMENT_CHAIN_ID;

  return (
    <div className="flex flex-col items-stretch gap-1 sm:items-end">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {phase === "pending" || phase === "absent" || (phase === "ready" && address === null) ? (
          <button type="button" className={buttonClass("primary")} onClick={openPicker}>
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
      <WalletPicker />
    </div>
  );
}

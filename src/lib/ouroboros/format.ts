export function padId(id: number): string {
  return Math.max(0, Math.floor(id)).toString().padStart(4, "0");
}

export function formatInt(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.floor(n));
}

export function formatRate(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "—";
  return `${formatInt(n)} / sec`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const clamped = Math.floor(ms);
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const centis = Math.floor((clamped % 1000) / 10);
  const frac = centis.toString().padStart(2, "0");
  if (minutes > 0) return `${minutes}:${seconds.toString().padStart(2, "0")}.${frac}`;
  return `${seconds}.${frac}s`;
}

export function shortHex(hex: string, head = 6, tail = 4): string {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (body.length <= head + tail) return hex.startsWith("0x") ? hex : `0x${body}`;
  const prefix = hex.startsWith("0x") ? "0x" : "";
  return `${prefix}${body.slice(0, head)}…${body.slice(-tail)}`;
}

export function formatToll(cents: number): string {
  if (!Number.isFinite(cents) || cents <= 0) return "Free";
  return formatUsd(cents);
}

export function formatUsd(cents: number): string {
  if (!Number.isFinite(cents)) return "—";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const frac = (abs % 100).toString().padStart(2, "0");
  return `${sign}$${dollars}.${frac}`;
}

export function formatEthWei(wei: string): string {
  try {
    const value = BigInt(wei);
    const whole = value / 10n ** 18n;
    const frac = (value % 10n ** 18n).toString().padStart(18, "0").slice(0, 12).replace(/0+$/, "");
    return frac ? `${whole.toString()}.${frac}` : whole.toString();
  } catch {
    return "—";
  }
}

export function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const seconds = Math.ceil(ms / 1000);
  return `${seconds}s`;
}

/** Exact-ish ETH for money that will be signed: never silently truncates to 0. */
export function formatEthExact(wei: bigint): string {
  if (wei === 0n) return "0";
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function formatDateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  }).format(new Date(ms));
}

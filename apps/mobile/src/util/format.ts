/**
 * Currency + date formatting helpers — mirror web lib/format.ts so the
 * two surfaces agree on display.
 */

export function formatCurrency(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function formatCurrencyShort(cents: number): string {
  const abs = Math.abs(cents);
  if (abs >= 100_000_00) {
    return `${cents < 0 ? "-" : ""}$${(abs / 100_000_00).toFixed(1)}M`;
  }
  if (abs >= 1_000_00) {
    return `${cents < 0 ? "-" : ""}$${(abs / 1_000_00).toFixed(1)}k`;
  }
  return formatCurrency(cents);
}

export function formatDate(iso: string): string {
  // Parse as YYYY-MM-DD without time so timezone shift doesn't move the
  // displayed date back a day. Transactions table stores naive dates.
  const [y, m, d] = iso.split("T")[0]!.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    month: "short",
    day:   "numeric",
    year:  new Date().getFullYear() === y ? undefined : "numeric",
  });
}

export function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const now  = Date.now();
  const sec  = Math.floor((now - then) / 1000);
  if (sec < 60)         return "just now";
  if (sec < 3600)       return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86_400)     return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 604_800)    return `${Math.floor(sec / 86_400)}d ago`;
  return formatDate(iso);
}

/**
 * Currency helpers. The entire API speaks integer CENTS (`amountCents`,
 * `balanceCents`, …) — these helpers convert between cents and display
 * strings. Never do float math on dollar values.
 */

export interface FormatCurrencyOptions {
  /** Show a leading `+` on positive amounts. */
  showSign?: boolean;
  /** Drop the `.00` on whole-dollar amounts. */
  compact?: boolean;
  /** ISO-4217 code (case-insensitive), default USD. A malformed code falls
   *  back to a bare `"12.34 XX"` render instead of throwing — user-supplied
   *  currency values (e.g. coach invoices) must never crash a screen. */
  currency?: string;
}

/** 123456 → "$1,234.56"; -500 → "-$5.00". */
export function formatCurrency(cents: number, opts: FormatCurrencyOptions = {}): string {
  const { showSign = false, compact = false, currency = "USD" } = opts;
  // Guard: negative zero (e.g. a negated $0 amount) would otherwise format
  // as "-$0.00" — normalize to plain zero before dividing.
  if (cents === 0) cents = 0;
  const dollars = cents / 100;
  const wholeDollar = cents % 100 === 0;
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: compact && wholeDollar ? 0 : 2,
      maximumFractionDigits: compact && wholeDollar ? 0 : 2,
    }).format(dollars);
  } catch {
    // Malformed currency code (Intl throws RangeError) — degrade, don't crash.
    formatted = `${dollars.toFixed(2)} ${currency}`;
  }
  return showSign && cents > 0 ? `+${formatted}` : formatted;
}

/**
 * Parse user-typed currency text into integer cents.
 * "1,234.56" → 123456; "$5" → 500; "" / garbage → null.
 * Rejects more than 2 decimal places rather than silently rounding.
 */
export function parseCurrency(input: string): number | null {
  const cleaned = input.replace(/[$,\s]/g, "");
  if (cleaned === "" || cleaned === "-" || cleaned === ".") return null;
  if (!/^-?\d*(\.\d{0,2})?$/.test(cleaned)) return null;
  const negative = cleaned.startsWith("-");
  const [wholeRaw = "", fracRaw = ""] = (negative ? cleaned.slice(1) : cleaned).split(".");
  const whole = wholeRaw === "" ? 0 : Number(wholeRaw);
  const frac = fracRaw === "" ? 0 : Number(fracRaw.padEnd(2, "0"));
  if (!Number.isSafeInteger(whole * 100 + frac)) return null;
  const cents = whole * 100 + frac;
  return negative ? -cents : cents;
}

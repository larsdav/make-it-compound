/**
 * Merchants where transaction amounts vary wildly across charges — so the
 * 3-of-6-months recurring heuristic mistakenly flags them as subscriptions
 * even though each charge is a one-off shopping trip.
 *
 * Why a hard list rather than relying purely on amount-variance: a user
 * who orders the same $35.99 thing from Amazon four months in a row would
 * pass any variance gate, but it's still not a "subscription" in the
 * sense the bill calendar / forecast care about. Better to skip the
 * whole category and let the user force-include the merchant via
 * /app/subscriptions if they actually treat it that way.
 *
 * Compared against the NORMALIZED merchant key (uppercase, prefix-stripped)
 * via lib/merchants/normalize. Add entries here in their normalized form.
 */
const VARIABLE_SPEND_MERCHANTS = new Set<string>([
  "AMAZON",
  "AMZN MKTP US",
  "AMZN MKTP",
  "AMZN",
  "AMAZON.COM",
  "WALMART",
  "WALMART.COM",
  "WAL-MART",
  "TARGET",
  "TARGET.COM",
  "COSTCO",
  "COSTCO WHOLESALE",
  "SAM'S CLUB",
  "SAMS CLUB",
  "KROGER",
  "WHOLE FOODS",
  "WHOLE FOODS MARKET",
  "TRADER JOE'S",
  "TRADER JOES",
  "ALDI",
  "PUBLIX",
  "SAFEWAY",
  "WEGMANS",
  "HEB",
  "H-E-B",
  "MEIJER",
  "HOME DEPOT",
  "THE HOME DEPOT",
  "LOWES",
  "LOWE'S",
  "BEST BUY",
  "EBAY",
  "ETSY",
  "PAYPAL",
  "VENMO",
  "ZELLE",
  "CASH APP",
  "APPLE CASH",
]);

/** True when the merchant's amounts vary too much for it to be a subscription. */
export function isKnownVariableSpend(normalizedMerchant: string): boolean {
  if (!normalizedMerchant) return false;
  return VARIABLE_SPEND_MERCHANTS.has(normalizedMerchant);
}

/**
 * Amount-variance gate as a backstop for merchants not on the explicit list.
 * A true subscription bills the same dollar amount each cycle (with maybe
 * a once-a-year price bump). When the max charge is 4× the min, we're
 * looking at variable shopping spend, not a recurring bill.
 *
 * Threshold 4× chosen empirically — high enough that a Netflix bump from
 * $9.99 → $15.99 (1.6×) doesn't get culled, low enough that an Amazon
 * "$50, $200, $35, $450" pattern does.
 *
 * Returns true when the spread is wide enough to skip the merchant.
 * Trivial spreads (1-2 charges, or all charges < $5) are not flagged.
 */
export function hasUnstableAmounts(amounts: number[]): boolean {
  if (amounts.length < 2) return false;
  const positive = amounts.filter((a) => a > 500); // ignore sub-$5 noise
  if (positive.length < 2) return false;
  const max = Math.max(...positive);
  const min = Math.min(...positive);
  return max / min > 4;
}

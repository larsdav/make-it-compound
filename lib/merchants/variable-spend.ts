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
 *
 * FROZEN for recurring purposes (Plaid recurring is live): Plaid won't create
 * a recurring stream for Amazon/Walmart/etc., so for stream-backed accounts
 * this gate is moot. It remains a HEURISTIC-ONLY backstop for accounts without
 * streams yet, and `isPaymentNetwork` (below) is still used app-wide for
 * category rule-writing — so don't delete the module — but don't keep growing
 * this retailer list to fix recurring false-positives; improve stream coverage
 * instead.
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
 * Payment-network merchants — the wire, not the purchase. A single
 * "VENMO" string covers rent, daycare, friend repayments, and gifts.
 * Categorizing one of these merchant-wide would blanket-tag every
 * unrelated charge from the same network, so the rule-write + match
 * paths bind to (merchant, amount) for this set only.
 *
 * Distinct from the broader VARIABLE_SPEND_MERCHANTS list, which also
 * includes retailers (Amazon, Walmart, etc). Single-category retailers
 * (Kroger, Whole Foods, …) are excluded from recurring-detection but SHOULD
 * get a single merchant-wide category rule. The "everything stores"
 * (isMultiCategoryRetailer — Amazon/eBay/Etsy/Walmart/Target) are the
 * EXCEPTION (2026-06-18): they never get a blanket rule and never auto-map,
 * because no one category/bucket is right for them (each order varies). See
 * isMultiCategoryRetailer below + lib/budget-methods/merchant-automap.
 */
const PAYMENT_NETWORK_MERCHANTS = new Set<string>([
  "PAYPAL",
  "VENMO",
  "ZELLE",
  "CASH APP",
  "APPLE CASH",
]);

/** True when the merchant is a money-movement wire whose category depends on amount. */
export function isPaymentNetwork(normalizedMerchant: string): boolean {
  if (!normalizedMerchant) return false;
  return PAYMENT_NETWORK_MERCHANTS.has(normalizedMerchant);
}

/**
 * "Everything stores" — retailers that sell across so many categories that no
 * single budget target (envelope / zero-based category / 50-30-20 bucket /
 * custom bucket) is correct for the merchant as a whole. Each order has to be
 * judged on its own, so these merchants are EXCLUDED from budget-method
 * auto-mapping by default: the Workers-AI pass never guesses them AND a manual
 * assignment never learns a blanket merchant rule — they always stay in the
 * manual review queue. (2026-06-18 — Amazon kept landing in Groceries.)
 *
 * Deliberately a STRICT subset of VARIABLE_SPEND_MERCHANTS: single-category
 * stores (Kroger, Whole Foods, Costco, …) vary in AMOUNT but are reliably one
 * category, so they keep their merchant-wide rule. This is only the DEFAULT —
 * users override it per-merchant via merchant_automap_overrides (migration
 * 0105); resolve the effective set with lib/budget-methods/merchant-automap.
 * Compared against the NORMALIZED merchant key (lib/merchants/normalize).
 */
const MULTI_CATEGORY_RETAILERS = new Set<string>([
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
  "EBAY",
  "ETSY",
]);

/** The default everything-store list (normalized keys), for the override UI to
 *  render the seeded entries a user can toggle back to auto-mapping. */
export function multiCategoryRetailerDefaults(): readonly string[] {
  return [...MULTI_CATEGORY_RETAILERS];
}

/**
 * True when the merchant sells across too many categories for any single budget
 * target to be correct, so it is left for manual per-order assignment by
 * DEFAULT (no AI guess, no learned merchant rule). Input is the NORMALIZED
 * merchant key. This is the default only — user overrides are applied on top in
 * lib/budget-methods/merchant-automap.resolveAbstainSet.
 */
export function isMultiCategoryRetailer(normalizedMerchant: string): boolean {
  if (!normalizedMerchant) return false;
  return MULTI_CATEGORY_RETAILERS.has(normalizedMerchant);
}

/**
 * Amount-variance gate as a backstop for merchants not on the explicit list.
 *
 * Replaces the original max/min > 4 spread heuristic, which silently
 * dropped legit subscriptions whose annual fee was much larger than the
 * monthly (e.g. $9.99/mo Spotify with a $99 once-a-year promo charge =
 * 10× spread). The modal-cluster check treats a merchant as recurring as
 * long as a dominant "typical charge" exists, even when occasional
 * outliers throw off the spread.
 *
 * Method: bucket charges into clusters where every member is within ±20%
 * of a representative amount. If the largest cluster covers ≥60% of the
 * data points, the merchant has a clear typical charge — recurring.
 * Anything more diffuse than that is variable spend.
 *
 * Returns true when the merchant looks variable (caller skips it).
 * Trivial samples (1-2 charges, or all charges < $5) are NOT flagged.
 *
 * @param amounts Transaction amounts in **cents** (integer). The noise-floor
 *   threshold of 500 means $5.00. Passing dollar amounts will misclassify
 *   virtually every transaction as sub-threshold noise and return false.
 */
export function hasUnstableAmounts(amounts: number[]): boolean {
  if (amounts.length < 2) return false;
  const positive = amounts.filter((a) => a > 500); // ignore sub-$5 noise
  if (positive.length < 2) return false;

  // Greedy cluster pass: for each candidate (each unique amount), count
  // how many points fall within ±20%. Track the largest cluster.
  const tol = 0.2;
  let bestCount = 0;
  for (const center of positive) {
    const lo = center * (1 - tol);
    const hi = center * (1 + tol);
    let count = 0;
    for (const a of positive) {
      if (a >= lo && a <= hi) count += 1;
    }
    if (count > bestCount) bestCount = count;
  }
  const dominance = bestCount / positive.length;
  return dominance < 0.6;
}

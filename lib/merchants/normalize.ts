/**
 * Merchant-name normalization — single source of truth.
 *
 * Plaid jitters merchant names between transactions for the same real-world
 * vendor: order IDs, store numbers, terminal codes, and dates routinely
 * tack onto the end. Raw equality misses these. The normalizer produces a
 * stable key so:
 *
 *   - `category_rules.pattern_normalized` matches across jitter
 *   - the recurring detector can group "AMZN MKTP US*1A2B3" with
 *     "AMZN MKTP US*9X8Y7" as the same merchant (future work)
 *
 * Rules applied (in order):
 *   1. Uppercase, trim, collapse whitespace
 *   2. Strip common Plaid prefixes ("PURCHASE AUTHORIZED ON …", "POS DEBIT",
 *      "CHECKCARD", "DEBIT CARD PURCHASE")
 *   3. Strip trailing date stamps (MM/DD, MM-DD, MM/DD/YY)
 *   4. Strip trailing store/order number tokens — any whitespace-separated
 *      token at the end that's mostly digits or contains an asterisk-id
 *      pattern (`*1A2B3`, `#12345`)
 *   5. Strip trailing 4+ digit runs (terminal/store codes)
 *   6. Final trim + whitespace collapse
 *
 * Conservative on purpose: if the input is short or already clean, return
 * it unchanged. Over-aggressive stripping is the failure mode that
 * actively hurts categorization ("UBER 8H37D" → "UBER" is good; but
 * "WALMART 12345" → "WALMART" might collapse Walmart with Walmart.com
 * if those should stay distinct). The current rules err toward
 * stripping; revisit if we see false-positive collapses in practice.
 */

const WHITESPACE = /\s+/g;

// Common Plaid prefixes that don't identify the merchant.
const PREFIXES = [
  /^PURCHASE\s+AUTHORIZED\s+ON\s+\d{2}\/\d{2}\s+/i,
  /^POS\s+DEBIT\s+/i,
  /^POS\s+PURCHASE\s+/i,
  /^DEBIT\s+CARD\s+PURCHASE\s+/i,
  /^CHECKCARD\s+\d*\s*/i,
  /^RECURRING\s+PAYMENT\s+/i,
  /^ACH\s+(DEBIT|CREDIT)\s+/i,
  /^EXTERNAL\s+TRANSFER\s+/i,
];

// Trailing tokens worth stripping — applied after prefix cleanup.
const TRAILING_DATE   = /\s+\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?\s*$/;
const TRAILING_ASTID  = /\s*\*\s*[A-Z0-9]{2,}\s*$/i;        // *1A2B3, * ABC123
const TRAILING_HASHID = /\s*#\s*[A-Z0-9]{2,}\s*$/i;         // #12345
const TRAILING_DIGITS = /\s+\d{4,}\s*$/;                    // 4+ trailing digits

/** The ~11-regex normalization core. Pure; called only on a cache miss. */
function computeNormalizeMerchant(raw: string): string {
  let s = raw.toUpperCase().trim().replace(WHITESPACE, " ");
  if (s.length === 0) return "";

  for (const re of PREFIXES) s = s.replace(re, "");

  // Strip up to 3 trailing junk segments — Plaid sometimes stacks
  // "DATE + STORE# + ORDERID" all at once.
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(TRAILING_DATE,   "");
    s = s.replace(TRAILING_ASTID,  "");
    s = s.replace(TRAILING_HASHID, "");
    s = s.replace(TRAILING_DIGITS, "");
    if (s === before) break;
  }

  return s.trim().replace(WHITESPACE, " ");
}

/**
 * Memoization cache, keyed on the raw input string. `normalizeMerchant` is a
 * pure deterministic function, so a cached result is never stale. The recurring
 * detectors call this 2-3× per transaction row across 1500-2000-row scans, and
 * Plaid sends the same raw merchant string across many rows — so the hit rate
 * on a single compute pass is high and the ~11 regexes only run once per
 * distinct string.
 *
 * Bounded to keep a long-lived Worker isolate from accumulating one entry per
 * distinct merchant string ever seen across all users. At the cap we clear the
 * whole map rather than evicting LRU — simpler, and the next compute pass
 * re-warms the entries it actually needs in a single sweep.
 */
const CACHE_MAX = 5000;
const normalizeCache = new Map<string, string>();

/**
 * Normalize a raw merchant string into a stable key. Returns "" for
 * empty/whitespace input (callers should treat empty as "skip").
 *
 * Idempotent — `normalizeMerchant(normalizeMerchant(x)) === normalizeMerchant(x)`.
 * Results are memoized per raw input (see `normalizeCache`).
 */
export function normalizeMerchant(raw: string | null | undefined): string {
  if (!raw) return "";

  const cached = normalizeCache.get(raw);
  if (cached !== undefined) return cached;

  const result = computeNormalizeMerchant(raw);

  if (normalizeCache.size >= CACHE_MAX) normalizeCache.clear();
  normalizeCache.set(raw, result);
  return result;
}

/**
 * The minimum normalized-key length we'll write to a rule or use to
 * back-apply across transactions. Below this, false-positive matches
 * on common substrings ("ATM", "VISA") overwhelm true matches.
 */
export const MIN_RULE_KEY_LENGTH = 4;
export const MAX_RULE_KEY_LENGTH = 100;

/** True when a normalized key is safe to use as a `contains` rule pattern. */
export function isUsableRuleKey(key: string): boolean {
  return key.length >= MIN_RULE_KEY_LENGTH && key.length <= MAX_RULE_KEY_LENGTH;
}

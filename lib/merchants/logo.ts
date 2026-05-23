/**
 * Merchant logo URL resolution.
 *
 * Source of truth, in order:
 *   1. Plaid's `logo_url` (when the SDK returns one — best quality, square)
 *   2. Clearbit Logo API derived from a guessed domain
 *      `https://logo.clearbit.com/<domain>` — free, no API key, returns
 *      transparent PNG, falls back gracefully (HTTP 404 → broken image
 *      that the UI hides with an onError handler)
 *   3. null → UI falls back to the category emoji
 *
 * The guessed domain is best-effort string surgery on the merchant name.
 * It's right often enough ("Spotify" → spotify.com, "Costco" → costco.com)
 * that Clearbit hits frequently. When it misses we get an HTML 404; the
 * row simply doesn't show a logo, which is the same as today.
 *
 * Privacy: the logo URL is stored in the user's transactions row, not
 * fetched per-render — the browser loads it directly from the CDN. We
 * never send transaction context to Clearbit; only the merchant name's
 * derived domain is in the URL path.
 */

const KNOWN_DOMAIN_OVERRIDES: Record<string, string> = {
  // Plaid often returns these merchant names; we know the right domain.
  "AMZN MKTP US":            "amazon.com",
  "AMAZON":                  "amazon.com",
  "AMAZON.COM":              "amazon.com",
  "AMZN":                    "amazon.com",
  "PAYPAL":                  "paypal.com",
  "VENMO":                   "venmo.com",
  "CASH APP":                "cash.app",
  "ZELLE":                   "zellepay.com",
  "APPLE.COM/BILL":          "apple.com",
  "APPLE":                   "apple.com",
  "GOOGLE *":                "google.com",
  "GOOGLE":                  "google.com",
  "NETFLIX":                 "netflix.com",
  "SPOTIFY USA":             "spotify.com",
  "SPOTIFY":                 "spotify.com",
  "UBER":                    "uber.com",
  "UBER EATS":               "ubereats.com",
  "LYFT":                    "lyft.com",
  "DOORDASH":                "doordash.com",
  "INSTACART":               "instacart.com",
  "TARGET":                  "target.com",
  "WALMART":                 "walmart.com",
  "COSTCO":                  "costco.com",
  "WHOLE FOODS MARKET":      "wholefoodsmarket.com",
  "TRADER JOE'S":            "traderjoes.com",
  "STARBUCKS":               "starbucks.com",
  "MCDONALDS":               "mcdonalds.com",
  "MCDONALD'S":              "mcdonalds.com",
  "CHIPOTLE":                "chipotle.com",
  "CHEVRON":                 "chevron.com",
  "SHELL":                   "shell.com",
  "EXXON":                   "exxonmobil.com",
  "T-MOBILE":                "t-mobile.com",
  "VERIZON":                 "verizon.com",
  "AT&T":                    "att.com",
  "COMCAST":                 "xfinity.com",
  "XFINITY":                 "xfinity.com",
  "DUKE ENERGY":             "duke-energy.com",
  "PG&E":                    "pge.com",
};

const COMPANY_SUFFIXES = /\s*(LLC|INC\.?|CORP\.?|LTD\.?|CO\.?|COMPANY)\s*$/i;

/**
 * Guess a domain from a merchant name. Returns null when we can't make a
 * confident guess (single-word, contains non-letters that suggest noise,
 * or is too short).
 */
export function guessDomainForMerchant(rawName: string | null | undefined): string | null {
  if (!rawName) return null;
  const trimmed = rawName.trim();
  if (trimmed.length < 3) return null;

  const upper = trimmed.toUpperCase();
  if (KNOWN_DOMAIN_OVERRIDES[upper]) return KNOWN_DOMAIN_OVERRIDES[upper];

  // Strip company suffixes ("Acme LLC" → "Acme") + drop store/order noise
  // that survived the earlier normalize pass.
  const cleaned = upper
    .replace(COMPANY_SUFFIXES, "")
    .replace(/\*.*$/, "")            // anything after an asterisk
    .replace(/[^A-Z0-9\s]/g, " ")    // strip punctuation
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 3) return null;

  // Prefix-match against the overrides on the cleaned form — handles
  // "AMAZON RETAIL", "AMAZON FRESH", etc.
  for (const [prefix, domain] of Object.entries(KNOWN_DOMAIN_OVERRIDES)) {
    if (cleaned.startsWith(prefix)) return domain;
  }

  // Last resort: take the first word and append .com. Right often enough
  // for one-word brands ("Spotify", "Costco", "Netflix") that haven't
  // been picked up by the overrides above. Skip when the word is a
  // common too-generic English word that would 404.
  const firstWord = cleaned.split(" ")[0]!.toLowerCase();
  if (firstWord.length < 3) return null;
  if (TOO_GENERIC.has(firstWord)) return null;
  return `${firstWord}.com`;
}

// Words that, used alone, almost certainly won't map to a real brand domain.
// Keeps Clearbit 404s down (lower bandwidth, faster perceived load).
const TOO_GENERIC = new Set([
  "atm", "the", "and", "for", "from", "with", "shop", "store", "fees",
  "fee", "interest", "deposit", "withdraw", "payment", "pay", "online",
  "transfer", "credit", "debit", "check", "cash", "service", "monthly",
]);

/**
 * Resolve a logo URL for a transaction. Prefer the Plaid-provided URL
 * (already verified against the merchant), fall back to a Clearbit
 * lookup based on a guessed domain.
 */
export function resolveMerchantLogoUrl(
  plaidLogoUrl: string | null | undefined,
  merchantName: string | null | undefined,
): string | null {
  if (plaidLogoUrl && plaidLogoUrl.startsWith("http")) return plaidLogoUrl;
  const domain = guessDomainForMerchant(merchantName);
  if (!domain) return null;
  return `https://logo.clearbit.com/${domain}`;
}

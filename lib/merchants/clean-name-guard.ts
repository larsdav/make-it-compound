/**
 * Credibility guard for AI-proposed merchant display names.
 *
 * The Workers-AI categorization pass (lib/ai/categorize.ts) returns a "short
 * merchant name" alongside each category, and that string is written verbatim
 * into `transactions.merchant_name_normalized` — which every surface prefers
 * for display (`merchant_name_normalized || merchant_name || name`). An 8B
 * model occasionally hallucinates that cleanup: `WCI*ACESOLIDWASTE` came back
 * as "Idwaste" (a mid-word slice of `acesol·idwaste`), which then labeled the
 * founder's trash-collection subscription "Idwaste" everywhere (2026-07-13).
 *
 * The guard accepts a proposed name only when, after stripping case and
 * non-alphanumerics, it appears in the raw descriptor STARTING AT A TOKEN
 * BOUNDARY (raw tokens = runs of alphanumerics). That keeps the legitimate
 * cleanups —
 *   "AMAZON.COM*1A2B3"   → "Amazon"          (prefix of a token)
 *   "WCI*ACESOLIDWASTE"  → "Ace Solid Waste" (aligned at the token start)
 *   "SQ *JOES COFFEE"    → "Joes Coffee"     (aligned mid-descriptor)
 * — while rejecting mid-word inventions like "Idwaste" (starts inside
 * `acesolidwaste`).
 *
 * Deliberate trade-off: pure brand EXPANSIONS the model "knows" (e.g.
 * "MSFT*XBOX" → "Microsoft") are also rejected, because they're
 * indistinguishable from hallucinations by construction. That's safe: the AI
 * pass only runs for merchants Plaid Enrich has NOT classified (sync skips AI
 * when an entity id exists), and Enrich's `cleanMerchantName` — real entity
 * data, not a guess — is what supplies proper brand names on the rule/PFC
 * paths. A rejected row keeps its truthful raw descriptor.
 */

/** Lowercase and strip everything but letters/digits. */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/gi, "");
}

/**
 * True when `cleaned` is a credible display cleanup of the raw bank
 * descriptor `raw` — i.e. its squashed form occurs in the squashed raw
 * string starting at a token boundary. Empty/1-char cleanups are never
 * credible.
 */
export function isCredibleMerchantCleanup(raw: string, cleaned: string): boolean {
  const normClean = squash(cleaned);
  if (normClean.length < 2) return false;

  // Tokenize the raw descriptor on non-alphanumerics and record where each
  // token begins inside the squashed concatenation.
  const tokens = raw.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (tokens.length === 0) return false;
  const concat = tokens.join("");
  const tokenStarts = new Set<number>();
  let offset = 0;
  for (const t of tokens) {
    tokenStarts.add(offset);
    offset += t.length;
  }

  // Accept when the cleaned name occurs at any token-start offset.
  let idx = concat.indexOf(normClean);
  while (idx !== -1) {
    if (tokenStarts.has(idx)) return true;
    idx = concat.indexOf(normClean, idx + 1);
  }
  return false;
}

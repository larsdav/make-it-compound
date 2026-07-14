/**
 * Pure helpers for the mobile "smart search" affordance (2026-07-14 —
 * mobile parity for the server's smart transaction search pipeline,
 * app/api/app/transactions/search/route.ts / lib/search/transactions-smart.ts).
 * No React here so the eligibility heuristic and pill formatting can be
 * exercised directly without mounting a component.
 */

import { formatCurrency, formatDate, type Transaction } from "@compound/shared";
import type { TransactionSearchIntent, TransactionSearchResult } from "@/lib/api";

/** Example queries — shown as chips when the search box is focused + empty
 *  (item 3) and again inside the "no smart matches either" empty state
 *  (item 5). Each exercises a different part of the pipeline: free-text
 *  semantic, a relative date phrase, and a dollar bound. */
export const SMART_SEARCH_EXAMPLES = [
  "coffee last month",
  "refunds this year",
  "subscriptions under $15",
] as const;

const DATE_WORDS = [
  "today", "yesterday", "tomorrow", "week", "weekend", "month", "year", "quarter",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
];

/**
 * True when the query looks specific enough to be worth the smart
 * pipeline's extra round trip (an embedding inference + Vectorize query):
 * 3+ words, a dollar amount, or a date-ish word. The plain substring filter
 * (already wired into the list's server-side `q` param) stays instant for
 * short/simple queries — this only gates the ADDITIONAL smart affordance.
 */
export function isSmartSearchEligible(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 3) return true;
  if (/\$\s?\d/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return DATE_WORDS.some((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(lower));
}

/** Renders `response.intent` into short display pills, e.g.
 *  ["Jun 1 – Jun 30", "Over $50", "Money out"]. Order: date, amount,
 *  direction. Empty array when the intent carried no structured signal
 *  (pure semantic query). */
export function formatIntentPills(intent: TransactionSearchIntent): string[] {
  const pills: string[] = [];

  if (intent.dateFrom && intent.dateTo) {
    pills.push(`${formatDate(intent.dateFrom, "short")} – ${formatDate(intent.dateTo, "short")}`);
  } else if (intent.dateFrom) {
    pills.push(`Since ${formatDate(intent.dateFrom, "short")}`);
  } else if (intent.dateTo) {
    pills.push(`Through ${formatDate(intent.dateTo, "short")}`);
  }

  if (intent.amountMinCents != null && intent.amountMaxCents != null) {
    pills.push(
      `${formatCurrency(intent.amountMinCents, { compact: true })}–${formatCurrency(intent.amountMaxCents, { compact: true })}`,
    );
  } else if (intent.amountMinCents != null) {
    pills.push(`Over ${formatCurrency(intent.amountMinCents, { compact: true })}`);
  } else if (intent.amountMaxCents != null) {
    pills.push(`Under ${formatCurrency(intent.amountMaxCents, { compact: true })}`);
  }

  if (intent.direction === "spend") pills.push("Money out");
  if (intent.direction === "income") pills.push("Money in");

  return pills;
}

/**
 * Adapts one smart-search hit into the shape `TransactionRow`
 * (components/ui/TransactionRow.tsx) expects, so the smart-results section
 * can reuse the exact same row the plain list renders. Fields the row
 * doesn't read (accountId, logoUrl, createdAt, excludedFromRate,
 * categoryId) get inert placeholders — the row's category display comes
 * from the separate categoryName/Icon/Color props, not `transaction.categoryId`.
 */
export function toRowTransaction(hit: TransactionSearchResult): Transaction {
  return {
    id: hit.id,
    date: hit.date,
    merchantName: hit.merchantName,
    name: hit.name,
    amountCents: hit.amountCents,
    categoryId: null,
    accountId: "",
    notes: hit.notes,
    pending: hit.pending,
    logoUrl: null,
    createdAt: hit.date,
    excludedFromRate: false,
    methodBucket: hit.bucketOrCategory ?? null,
  };
}

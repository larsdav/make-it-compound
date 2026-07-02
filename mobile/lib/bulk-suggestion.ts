/**
 * Bulk-categorize suggestion math for the transactions list, extracted from
 * the screen so it runs in the node vitest env. Pure: pages in, best
 * suggestion out.
 */

import type { TransactionsResponse } from "@compound/shared";

export const BULK_SUGGESTION_MIN_COUNT = 3;

/**
 * The top merchant (by uncategorized txn count) with >=3 hits, or null.
 * Client-side over loaded pages. `dismissedMerchants` (the persisted ✕
 * dismissals — lib/suggestion-dismissals.ts) are skipped, so dismissing one
 * merchant surfaces the next-best candidate instead of nothing.
 */
export function findBulkSuggestion(
  pages: TransactionsResponse[],
  dismissedMerchants: ReadonlySet<string> = new Set(),
): { merchant: string; ids: string[] } | null {
  const counts = new Map<string, string[]>();
  for (const page of pages) {
    for (const t of page.transactions) {
      if (t.categoryId) continue; // already categorized
      const key = t.merchantName?.trim() || t.name.trim();
      if (!key || dismissedMerchants.has(key)) continue;
      const bucket = counts.get(key) ?? [];
      bucket.push(t.id);
      counts.set(key, bucket);
    }
  }
  let best: { merchant: string; ids: string[] } | null = null;
  for (const [merchant, ids] of counts) {
    if (ids.length >= BULK_SUGGESTION_MIN_COUNT && (!best || ids.length > best.ids.length)) {
      best = { merchant, ids };
    }
  }
  return best;
}

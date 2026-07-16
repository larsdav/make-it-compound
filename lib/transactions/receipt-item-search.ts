/**
 * Receipt line-item search (2026-07-16) — makes "which trip had the protein
 * shakes?" findable from the transactions list `q` box on both clients.
 *
 * Transactions live in the LEDGER shards but extractions live on
 * `transaction_attachments` in DB_CORE, so this can't be a join: the list
 * queries call `searchReceiptItems` first, then OR the returned transaction
 * ids into their WHERE. Match semantics mirror the FTS path (every query
 * token must PREFIX a word of one item's name — "shake" matches "Shakes",
 * "shakes" does not match "Shake", same as `"shake"*` in FTS5), verified in
 * JS against parsed ITEM NAMES only, so JSON keys / merchant fields / status
 * strings can never produce a false hit (the SQL LIKE is just a prefilter).
 * Capped at 50 matches (newest attachments first) to stay inside D1's
 * bound-param headroom. Best-effort at every call site — a failure returns
 * an empty map, never fails the list.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { parseStoredExtraction, type ReceiptExtraction } from "./receipt-extract";

const MAX_MATCHES = 50;
const PREFILTER_ROWS = 400;

/** Normalized query tokens (lowercase, alphanumeric, ≥2 chars). Empty array
 *  = query not item-searchable (too short / punctuation only). */
export function receiptItemQueryTokens(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((t) => t.length >= 2);
}

/** First item whose name matches EVERY token as a word prefix, or null. */
export function findMatchingItemName(extraction: ReceiptExtraction, tokens: string[]): string | null {
  if (tokens.length === 0) return null;
  for (const it of extraction.items) {
    const words = it.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (tokens.every((t) => words.some((w) => w.startsWith(t)))) return it.name;
  }
  return null;
}

/**
 * transactionId → matched item name, for the household's done extractions.
 * The name is the row hint ("Receipt: Fairlife Protein Shake") so a result
 * that doesn't obviously match the query explains itself.
 */
export async function searchReceiptItems(
  env: CompoundEnv,
  userIds: string[],
  q: string,
): Promise<Map<string, string>> {
  const tokens = receiptItemQueryTokens(q);
  const out = new Map<string, string>();
  if (tokens.length === 0 || userIds.length === 0) return out;

  // SQL prefilter on the longest token (LIKE %tok% is a superset of the JS
  // word-prefix check; SQLite LIKE is case-insensitive for ASCII).
  const longest = tokens.reduce((a, b) => (b.length > a.length ? b : a));
  const like = `%${longest.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const ph = userIds.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT transaction_id, extraction_json FROM transaction_attachments
       WHERE user_id IN (${ph}) AND extraction_status = 'done'
         AND extraction_json LIKE ? ESCAPE '\\'
       ORDER BY created_at DESC LIMIT ${PREFILTER_ROWS}`,
    )
    .bind(...userIds, like)
    .all<{ transaction_id: string; extraction_json: string | null }>();

  for (const r of results ?? []) {
    if (out.size >= MAX_MATCHES) break;
    if (out.has(r.transaction_id)) continue;
    const ex = parseStoredExtraction(r.extraction_json);
    if (!ex) continue;
    const hit = findMatchingItemName(ex, tokens);
    if (hit) out.set(r.transaction_id, hit);
  }
  return out;
}

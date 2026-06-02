/**
 * KV-backed pagination cursor for per-user crons.
 *
 * The per-user crons (nudge, monthly-report, weekly-score) process at most
 * BATCH users per run to stay inside the worker CPU budget. With a plain
 * `LIMIT BATCH` and no cursor, the SAME first BATCH users (by row order) are
 * processed every run and everyone past BATCH is never reached — a
 * correctness bug today and a cost cliff the moment the cap is lifted.
 *
 * This helper keeps a `last processed user_id` in KV per cron. Each run
 * fetches the next page with `WHERE id > :cursor ORDER BY id`, then advances
 * the cursor. When a run returns fewer than BATCH rows it has reached the end,
 * so the cursor resets to "" and the next run starts from the top — giving
 * every eligible user coverage over a few runs regardless of total count.
 *
 * Ordering by the UUID `id` is stable and index-friendly (primary key). The
 * cursor is advisory: a missed or duplicated user across a wrap boundary is
 * harmless because every per-user write is idempotent (dedup ledgers / R2
 * idempotency / ON CONFLICT).
 */

import type { KVNamespace } from "@cloudflare/workers-types";

const PREFIX = "cron:cursor:";

export async function readCursor(kv: KVNamespace | undefined, cron: string): Promise<string> {
  if (!kv) return "";
  try {
    return (await kv.get(`${PREFIX}${cron}`)) ?? "";
  } catch {
    return "";
  }
}

/**
 * Persist the next cursor. Pass the last id of the page just processed and
 * whether the page was "full" (=== batchSize). A non-full page means we hit
 * the end, so reset to "" to wrap on the next run. No TTL — the cursor is
 * tiny and self-correcting.
 */
export async function writeCursor(
  kv:        KVNamespace | undefined,
  cron:      string,
  lastId:    string | null,
  wasFull:   boolean,
): Promise<void> {
  if (!kv) return;
  const next = wasFull && lastId ? lastId : "";
  try {
    await kv.put(`${PREFIX}${cron}`, next);
  } catch {
    /* best-effort — a lost cursor just re-processes from the top, idempotently */
  }
}

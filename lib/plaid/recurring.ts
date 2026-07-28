/**
 * Plaid Recurring Transactions — stream sync.
 *
 * Fires from the RECURRING_TRANSACTIONS:DEFAULT_UPDATE /
 * RECURRING_TRANSACTIONS:HISTORICAL_UPDATE webhook. Calls
 * /transactions/recurring/get and upserts `recurring_streams` rows in
 * compound-ledger.
 *
 * The streams are Plaid's own recurring detection — a stable stream_id
 * persists across syncs so we can upsert rather than delete+insert.
 * TOMBSTONED streams (cancelled subscriptions Plaid detected) are kept
 * in the table so lib/recurring.ts can surface "looks cancelled" signals.
 *
 * Pricing: $0.15 per connected account/month on top of transactions.
 *
 * Double-gated (2026-07-10) — bank-powered recurring/bill-stream detection
 * is a Compound Plus feature, mirroring syncInvestmentHoldings
 * (lib/plaid/investments.ts) exactly: (1) the `PLAID_RECURRING_ENABLED` env
 * flag must be "true", AND (2) the item owner must resolve 'plus' via
 * isPlusTier (lib/billing/tier.ts). Either gate failing no-ops the sync —
 * no Plaid call, no billing. Base-tier bill detection falls back to the
 * (already production-grade) heuristic in lib/recurring.ts, which ALSO
 * stops merging any previously-synced streams for a base-tier user — see
 * that file's loadPlaidStreams — so a Plus→Base downgrade can't leave a
 * stale "exact" next-charge date looking authoritative.
 *
 * The sync is a full replacement per item (not cursor-based) — Plaid
 * returns the complete current set of streams on every call. We upsert
 * everything returned and mark any previously-known streams for that
 * item as TOMBSTONED if they're no longer present (Plaid may have
 * already marked them TOMBSTONED, but we do it defensively).
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptStoredPlaidAccessToken } from "@/lib/encryption";
import { resolvePfc } from "@/lib/categories/pfc-mapping";

const log = logger.child({ module: "plaid.recurring" });

interface PlaidItemRow {
  id:                     string;
  user_id:                string;
  item_id:                string;
  access_token_encrypted: string;
}

interface PlaidRecurringStream {
  stream_id:            string;
  account_id:           string;   // Plaid account_id (not our internal id)
  category_id?:         string | null;
  category?:            string[] | null;
  description:          string;
  merchant_name?:       string | null;
  first_date:           string;
  last_date:            string;
  frequency:            string;
  transaction_ids:      string[];
  average_amount?:      { amount?: number | null; iso_currency_code?: string | null } | null;
  last_amount?:         { amount?: number | null; iso_currency_code?: string | null } | null;
  is_active:            boolean;
  status:               string;
  /** Plaid's predicted date of the next occurrence (newer API versions).
   *  Optional — absent on older responses; stored into recurring_streams
   *  .next_date for the forecast / cash-flow calendar to consume. */
  predicted_next_date?: string | null;
  personal_finance_category?: {
    primary?:   string | null;
    detailed?:  string | null;
    /** Plaid's confidence in its own classification (migration 0140). */
    confidence_level?: string | null;
  } | null;
  /** True when the user edited this stream at Plaid's end (e.g. via a
   *  connected finance app) — a signal the existing status/is_active fields
   *  don't carry. Not consulted by any cancellation heuristic yet; persisted
   *  (migration 0140) for future use. */
  is_user_modified?: boolean | null;
  last_user_modified_datetime?: string | null;
}

/** Display label for a stream — Plaid often sends an empty-string merchant. */
function streamLabel(s: PlaidRecurringStream): string {
  return s.merchant_name?.trim() || s.description?.trim() || "a merchant";
}

/** Plaid PFC primaries that mean "money transfer," not a real charge. */
function isTransferPfc(primary?: string | null): boolean {
  return primary === "TRANSFER_IN" || primary === "TRANSFER_OUT";
}

/** Human cadence suffix for notification copy. */
function cadenceSuffix(frequency: string): string {
  switch (frequency) {
    case "WEEKLY":       return "/week";
    case "BIWEEKLY":     return " every 2 weeks";
    case "SEMI_MONTHLY": return " twice a month";
    case "MONTHLY":      return "/month";
    case "ANNUALLY":     return "/year";
    default:             return "";
  }
}

interface PlaidRecurringResponse {
  inflow_streams:  PlaidRecurringStream[];
  outflow_streams: PlaidRecurringStream[];
  request_id:      string;
}

function toCents(amount: number | null | undefined): number {
  if (!amount) return 0;
  return Math.round(Math.abs(amount) * 100);
}

/**
 * Map a set of Plaid transaction ids → their merchant_entity_id, batched.
 * Returns only the ids that have a non-null entity. Chunked so the IN()
 * list never exceeds D1's bound-parameter limit.
 */
async function mapTxnIdsToEntity(
  env:     CompoundEnv,
  userId:  string,
  txnIds:  string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = Array.from(new Set(txnIds.filter(Boolean)));
  const CHUNK = 90;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const batch = unique.slice(i, i + CHUNK);
    const ph = batch.map(() => "?").join(",");
    const { results } = await ledgerForUser(userId, env)
      .prepare(
        `SELECT plaid_transaction_id, merchant_entity_id
         FROM transactions
         WHERE user_id = ? AND plaid_transaction_id IN (${ph})
           AND merchant_entity_id IS NOT NULL`,
      )
      .bind(userId, ...batch)
      .all<{ plaid_transaction_id: string; merchant_entity_id: string }>();
    for (const r of results ?? []) out.set(r.plaid_transaction_id, r.merchant_entity_id);
  }
  return out;
}

/** Most common entity id among a stream's transactions, or null. */
function dominantEntityId(txnIds: string[], txnIdToEntity: Map<string, string>): string | null {
  const counts = new Map<string, number>();
  for (const id of txnIds) {
    const ent = txnIdToEntity.get(id);
    if (ent) counts.set(ent, (counts.get(ent) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [ent, n] of counts) {
    if (n > bestN) { best = ent; bestN = n; }
  }
  return best;
}

/**
 * Seed a category for a stream's member transactions that are still
 * uncategorized. Plaid recurring streams are a strong recurring signal, so
 * if PFC resolves to one of the user's categories we apply it — but ONLY to
 * rows with NULL category_id, so we never clobber a system/rule/user choice.
 * Scoped by user_id + plaid_transaction_id; category_source set to 'pfc'.
 */
async function categorizeStreamTransactions(
  env:              CompoundEnv,
  userId:           string,
  stream:           PlaidRecurringStream,
  categoryIdByName: Map<string, string>,
): Promise<void> {
  const txnIds = (stream.transaction_ids ?? []).filter(Boolean);
  if (txnIds.length === 0) return;

  // We don't pass amount to resolvePfc: its inflow/outflow sign guard would
  // need stream type threaded through, and PFC `detailed` already implies
  // direction for the categories we map, so the amount sign-check is skipped.
  const resolved = resolvePfc(
    stream.personal_finance_category?.primary,
    stream.personal_finance_category?.detailed,
    categoryIdByName,
    undefined,
  );
  if (!resolved) return;

  const CHUNK = 90;
  for (let i = 0; i < txnIds.length; i += CHUNK) {
    const batch = txnIds.slice(i, i + CHUNK);
    const ph = batch.map(() => "?").join(",");
    await ledgerForUser(userId, env)
      .prepare(
        `UPDATE transactions
           SET category_id = ?, category_source = 'pfc',
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ? AND plaid_transaction_id IN (${ph})
           AND category_id IS NULL`,
      )
      .bind(resolved.categoryId, userId, ...batch)
      .run();
  }
}

/**
 * Delete every recurring_streams row tied to a set of internal account ids.
 *
 * Plaid recurring streams are scoped to a live Plaid Item — its stream_ids are
 * item-scoped and only refreshed while that Item syncs. Once the Item is
 * removed at Plaid (disconnect/revoke) its streams are orphaned forever: Plaid
 * will never TOMBSTONE them (it no longer knows about them), so loadPlaidStreams
 * keeps surfacing them as live bills. Worse, re-linking the same bank issues a
 * NEW Item with NEW stream_ids while the repointed account keeps the same
 * internal id — leaving the dead streams AND the fresh ones both active, which
 * enrichBillsWithPlaidStreams renders as DUPLICATE subscriptions/bills.
 *
 * So whenever an account stops belonging to its current Item — on disconnect,
 * and on re-link repoint — drop its streams. The next recurring sync repopulates
 * a clean set from the live Item. Chunked at 90 to respect D1's bound-param cap.
 */
export async function deleteRecurringStreamsForAccounts(
  userId:     string,
  accountIds: string[],
  env:        CompoundEnv,
): Promise<number> {
  const unique = Array.from(new Set(accountIds.filter(Boolean)));
  if (unique.length === 0) return 0;
  const ledger = ledgerForUser(userId, env);
  let deleted = 0;
  const CHUNK = 90;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const batch = unique.slice(i, i + CHUNK);
    const ph = batch.map(() => "?").join(",");
    try {
      const res = await ledger
        .prepare(`DELETE FROM recurring_streams WHERE user_id = ? AND account_id IN (${ph})`)
        .bind(userId, ...batch)
        .run();
      deleted += res.meta?.changes ?? 0;
    } catch {
      // Table may not exist pre-migration — degrade silently.
    }
  }
  return deleted;
}

/**
 * Sync recurring streams for one Plaid item into recurring_streams.
 * Returns counts of upserted + tombstoned rows.
 */
export async function syncRecurringStreams(
  plaidItemId: string,
  envArg?:     CompoundEnv,
): Promise<{ upserted: number; tombstoned: number }> {
  const stats = { upserted: 0, tombstoned: 0 };

  const env = envArg ?? (await getEnvAsync());

  if (env.PLAID_RECURRING_ENABLED !== "true") {
    // Feature flag off — never call /transactions/recurring/get, so the
    // recurring product is never initialized and Plaid never starts firing
    // the RECURRING_TRANSACTIONS webhook or billing the $0.15/account/mo for
    // it. Bill detection falls back to the heuristic in lib/recurring.ts.
    // This is the single choke point: every caller (initial-link queue,
    // webhook, onboarding workflow, manual /api/plaid/recurring/sync) routes
    // through here, so the gate covers all of them. Flip the flag to enable.
    //
    // DOUBLE GATE (2026-07-10): even with the flag on, a base-tier owner is
    // stopped by the Compound Plus tier check below (right after the item
    // loads, mirroring syncInvestmentHoldings) — both gates must pass for the
    // billable Plaid call to fire. See the file header for the full rationale.
    return stats;
  }

  // 1. Load item + access token
  const item = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, item_id, access_token_encrypted
       FROM plaid_items WHERE item_id = ? AND status != 'disconnected' LIMIT 1`,
    )
    .bind(plaidItemId)
    .first<PlaidItemRow>();

  if (!item) {
    log.warn("recurring_item_not_found", { plaidItemId });
    return stats;
  }

  // Compound Plus gate (2026-07-10) — bank-powered recurring/bill-stream
  // detection is a Plus feature, and each connected account bills ~$0.15/mo
  // once this product initializes at Plaid. A base-tier owner never triggers
  // the billable /transactions/recurring/get call; the (already production-
  // grade) heuristic detector in lib/recurring.ts is the fallback, and the
  // user can upgrade. Mirrors syncInvestmentHoldings's gate exactly, including
  // resolving against the item OWNER (household tier inheritance applies
  // inside isPlusTier).
  const { isPlusTier } = await import("@/lib/billing/tier");
  if (!(await isPlusTier(item.user_id, env))) {
    log.info("recurring_sync_skipped_base_tier", { plaidItemId, userId: item.user_id });
    return stats;
  }

  const accessToken = decryptStoredPlaidAccessToken(item.access_token_encrypted);
  const plaid = createPlaidClient();

  // 2. Call /transactions/recurring/get
  let response: PlaidRecurringResponse;
  try {
    const { data } = await callPlaid(() =>
      (plaid as unknown as {
        transactionsRecurringGet: (req: { access_token: string }) => Promise<{ data: PlaidRecurringResponse }>;
      }).transactionsRecurringGet({ access_token: accessToken }),
    );
    response = data;
  } catch (err) {
    const info = classifyPlaidError(err);
    // PRODUCT_NOT_READY: Plaid hasn't finished analysing the Item's history
    // yet. Recurring data is DERIVED from the `transactions` product (it is
    // not separately initialized — see additionalConsentedProducts), so on a
    // fresh link the initial_link call almost always lands here: Plaid needs
    // 180+ days of history before it will emit streams. It resolves itself —
    // Plaid pushes RECURRING_TRANSACTIONS_UPDATE once ready and the webhook
    // path re-runs this sync.
    //
    // Treating it as a hard error had three costs: an ERROR-level log (and
    // Sentry event) on essentially every new Plus item link; a
    // `category:"unknown"` classification, since the shared classifier has no
    // mapping for it; and — on the WEBHOOK path — a throw that propagates
    // through markPlaidEventFailed and re-throws to make the Cloudflare Queue
    // retry, burning the retry budget toward the DLQ on a condition no retry
    // can fix. It also surfaced as a user-visible failure on the manual
    // /api/plaid/recurring/sync route.
    //
    // Return empty stats and wait for the webhook — byte-for-byte the same
    // contract as syncInvestmentHoldings (lib/plaid/investments.ts) and
    // initialSync (lib/plaid/sync.ts), the two sibling paths that already got
    // this right. Keep all three in step.
    if (info.errorCode === "PRODUCT_NOT_READY") {
      log.info("recurring_not_ready", { plaidItemId });
      return stats;
    }
    log.error("recurring_sync_plaid_error", { plaidItemId, category: info.category, code: info.errorCode });
    throw err;
  }

  // 3. Resolve Plaid account_id → our internal account id
  const plaidAccountIds = Array.from(new Set([
    ...response.inflow_streams.map((s) => s.account_id),
    ...response.outflow_streams.map((s) => s.account_id),
  ]));

  const accountMap = new Map<string, string>(); // plaid_account_id → our id
  if (plaidAccountIds.length > 0) {
    const ph = plaidAccountIds.map(() => "?").join(",");
    const rows = await env.DB_CORE
      .prepare(`SELECT id, plaid_account_id FROM accounts WHERE plaid_account_id IN (${ph}) AND user_id = ?`)
      .bind(...plaidAccountIds, item.user_id)
      .all<{ id: string; plaid_account_id: string }>();
    for (const r of rows.results ?? []) accountMap.set(r.plaid_account_id, r.id);
  }

  // User's category name → id map, for PFC auto-categorization. Same source
  // the main sync uses (lib/plaid/sync.ts) so the names line up — active
  // only, so streams never auto-categorize into an archived category.
  const { results: catRows } = await env.DB_CORE
    .prepare("SELECT id, name FROM categories WHERE user_id = ? AND is_archived = 0")
    .bind(item.user_id)
    .all<{ id: string; name: string }>();
  const categoryIdByName = new Map((catRows ?? []).map((c) => [c.name, c.id]));

  // 4a. Resolve merchant_entity_id for every stream from its member
  // transactions, in one batched pass. Plaid streams carry transaction_ids
  // but no entity id; our transactions table has merchant_entity_id from
  // Enrich. Mapping plaid_transaction_id → merchant_entity_id lets us store
  // the dominant entity per stream for jitter-immune matching downstream.
  const allStreams = [...response.inflow_streams, ...response.outflow_streams];
  // Ledger seam — recurring_streams reads/writes target the item owner's ledger.
  const ledger = ledgerForUser(item.user_id, env);
  const txnIdToEntity = await mapTxnIdsToEntity(
    env,
    item.user_id,
    allStreams.flatMap((s) => s.transaction_ids ?? []),
  );

  // 4c. New-charge detection prep. Pull the stream ids we already have for
  // THIS item's accounts. If we have none, this is the item's baseline sync —
  // we suppress new-charge notifications so first-connect doesn't fire one for
  // every pre-existing subscription. Genuinely new streams in later syncs do
  // notify (once-ever via dedupeId). Account ids come from DB_CORE; streams
  // live in DB_LEDGER (no cross-DB join).
  const itemAccountRows = await env.DB_CORE
    .prepare("SELECT id FROM accounts WHERE plaid_item_id = ? AND user_id = ?")
    .bind(item.id, item.user_id)
    .all<{ id: string }>();
  const itemAccountIds = (itemAccountRows.results ?? []).map((r) => r.id);
  const existingStreamIds = new Set<string>();
  if (itemAccountIds.length > 0) {
    const ph = itemAccountIds.map(() => "?").join(",");
    const ex = await ledger
      .prepare(`SELECT plaid_stream_id FROM recurring_streams WHERE user_id = ? AND account_id IN (${ph})`)
      .bind(item.user_id, ...itemAccountIds)
      .all<{ plaid_stream_id: string }>();
    for (const r of ex.results ?? []) existingStreamIds.add(r.plaid_stream_id);
  }
  const isBaselineSync = existingStreamIds.size === 0;
  const newlyDetected: { label: string; cents: number; frequency: string; streamId: string }[] = [];

  // 5. Upsert inflow + outflow streams. Collect all upserts into ONE batch and
  // run the (independent) per-stream categorization in parallel afterward —
  // was 2 serialized round trips per stream (≈2N for a 20-60 stream user).
  const streamWrites: D1PreparedStatement[] = [];
  const categorizeCalls: Array<() => Promise<unknown>> = [];
  for (const [streamType, streams] of [
    ["inflow",  response.inflow_streams],
    ["outflow", response.outflow_streams],
  ] as const) {
    for (const stream of streams) {
      const internalAccountId = accountMap.get(stream.account_id);
      if (!internalAccountId) {
        log.warn("recurring_account_not_found", { plaidItemId, plaidAccountId: stream.account_id });
        continue;
      }

      const avgCents  = toCents(stream.average_amount?.amount);
      const lastCents = toCents(stream.last_amount?.amount);
      const entityId  = dominantEntityId(stream.transaction_ids ?? [], txnIdToEntity);

      streamWrites.push(
        ledger
          .prepare(
            `INSERT INTO recurring_streams
               (user_id, account_id, plaid_stream_id, stream_type,
                merchant_name, description, status, frequency,
                average_amount_cents, last_amount_cents,
                pfc_primary, pfc_detailed, merchant_entity_id,
                first_date, last_date, next_date, is_active, raw_json,
                pfc_confidence, is_user_modified, last_user_modified_at,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                     strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                     strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT (user_id, plaid_stream_id) DO UPDATE SET
               account_id           = excluded.account_id,
               stream_type          = excluded.stream_type,
               merchant_name        = excluded.merchant_name,
               description          = excluded.description,
               status               = excluded.status,
               frequency            = excluded.frequency,
               average_amount_cents = excluded.average_amount_cents,
               last_amount_cents    = excluded.last_amount_cents,
               pfc_primary          = excluded.pfc_primary,
               pfc_detailed         = excluded.pfc_detailed,
               merchant_entity_id   = excluded.merchant_entity_id,
               first_date           = excluded.first_date,
               last_date            = excluded.last_date,
               next_date            = excluded.next_date,
               is_active            = excluded.is_active,
               raw_json             = excluded.raw_json,
               pfc_confidence       = excluded.pfc_confidence,
               is_user_modified     = excluded.is_user_modified,
               last_user_modified_at = excluded.last_user_modified_at,
               updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(
            item.user_id,
            internalAccountId,
            stream.stream_id,
            streamType,
            stream.merchant_name ?? null,
            stream.description,
            stream.status,
            stream.frequency,
            avgCents,
            lastCents,
            stream.personal_finance_category?.primary   ?? null,
            stream.personal_finance_category?.detailed  ?? null,
            entityId,
            stream.first_date ?? null,
            stream.last_date  ?? null,
            stream.predicted_next_date ?? null, // Plaid's predicted next occurrence (newer API)
            // Liveness, distinct from `status` (detection confidence): a paid-off
            // loan stays MATURE with is_active=false. Missing field → active.
            stream.is_active === false ? 0 : 1,
            JSON.stringify(stream),
            stream.personal_finance_category?.confidence_level ?? null,
            stream.is_user_modified === true ? 1 : stream.is_user_modified === false ? 0 : null,
            stream.last_user_modified_datetime ?? null,
          ),
      );

      // Auto-categorize uncategorized member transactions from Plaid PFC.
      // A stream is a strong "this recurs" signal, so seed a category for any
      // of its transactions still missing one — only touches NULL category_id
      // rows so we never override a system/rule/user categorization. Independent
      // of the upsert above (reads the stream object, not the stored row), so
      // it runs in parallel after the batch.
      categorizeCalls.push(() => categorizeStreamTransactions(env, item.user_id, stream, categoryIdByName));

      stats.upserted++;
      if (stream.status === "TOMBSTONED") stats.tombstoned++;

      // New-charge detection: a stream we've never stored for this item, that
      // Plaid is reasonably confident about (MATURE/EARLY_DETECTION), is an
      // outflow, and isn't a transfer → candidate for a "new recurring charge"
      // nudge. Suppressed entirely on the baseline sync (see below).
      if (
        !existingStreamIds.has(stream.stream_id) &&
        streamType === "outflow" &&
        (stream.status === "MATURE" || stream.status === "EARLY_DETECTION") &&
        !isTransferPfc(stream.personal_finance_category?.primary)
      ) {
        newlyDetected.push({
          label:     streamLabel(stream),
          cents:     lastCents > 0 ? lastCents : avgCents,
          frequency: stream.frequency,
          streamId:  stream.stream_id,
        });
      }
    }
  }
  if (streamWrites.length > 0) await ledger.batch(streamWrites);
  await Promise.all(categorizeCalls.map((fn) => fn()));

  // Fire "new recurring charge" notifications — but never on the item's
  // baseline sync (where every stream is "new" and would flood the bell).
  // dedupeId makes each stream notify at most once ever; the type is gated by
  // the user's in-app Plaid preference inside notify().
  if (!isBaselineSync && newlyDetected.length > 0) {
    const { notify } = await import("@/lib/notifications");
    for (const n of newlyDetected) {
      const amount = (n.cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
      void notify({
        userId:    item.user_id,
        type:      "recurring_detected",
        title:     `New recurring charge: ${n.label}`,
        body:      `We spotted a recurring ${amount}${cadenceSuffix(n.frequency)} charge from ${n.label}. Review it on your subscriptions page.`,
        actionUrl: "/app/subscriptions",
        metadata:  { plaid_stream_id: n.streamId, cents: n.cents, frequency: n.frequency },
        dedupeId:  `recurring_detected:${n.streamId}`,
      }, env);
    }
    log.info("recurring_new_charges_notified", { userId: item.user_id, count: newlyDetected.length });
  }

  // NOTE: we deliberately do NOT run a defensive "tombstone anything Plaid
  // didn't return this time" sweep. Plaid returns each ended stream with
  // status='TOMBSTONED' directly (counted above) and we store it verbatim;
  // loadPlaidStreams filters TOMBSTONED out of the active set. An earlier
  // sweep that inferred tombstoning from the response was both redundant and
  // a bug source (it falsely tombstoned other banks' active streams when one
  // item synced). If Plaid ever drops a stream entirely, the bill's gap-based
  // stale detection still catches it at the display layer.

  log.info("recurring_sync_complete", {
    plaidItemId,
    userId: item.user_id,
    upserted: stats.upserted,
    tombstoned: stats.tombstoned,
  });

  // Invalidate the KV caches so the next dashboard/bills load picks up
  // the fresh stream data immediately.
  try {
    const { invalidateRecurringCaches } = await import("@/lib/recurring");
    await invalidateRecurringCaches(item.user_id, env);
  } catch {
    // Non-fatal — the 25h TTL will expire naturally.
  }

  return stats;
}

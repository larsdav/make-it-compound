/**
 * Single-transaction detail assembly — the shared read behind BOTH the web
 * detail page (`/app/transactions/[id]`, server component) and the REST
 * mirror (`GET /api/transactions/[id]`), so the two clients can never
 * drift (specs/mobile-and-api.md).
 *
 * Widens the list-row shape with everything the database knows about one
 * transaction that a user might reasonably want (2026-07-15):
 *
 *   • the raw bank descriptor (`name`) vs the cleaned merchant name
 *   • how the category was decided (`category_source` + `ai_confidence`)
 *   • account (name/mask/institution), splits breakdown
 *   • transfer-pair membership + the counterpart leg
 *   • recurring: heuristic badge for everyone; the stored Plaid stream
 *     (frequency / average / next date) for Plus only — mirroring the
 *     bills read path's tier gate so a downgrade's stale streams never
 *     surface as authoritative dates (CLAUDE.md, PLAID_RECURRING_ENABLED)
 *   • merchant history — 12-month count / spend total / recent rows from
 *     the same merchant, household-scoped, keyed on the indexed
 *     merchant_entity_id when present (idx_transactions_user_entity) with
 *     a normalized-name fallback
 *
 * Every enrichment beyond the base row is BEST-EFFORT: a lookup failure
 * logs and omits the section, never fails the read. All wire fields are
 * additive/optional (`transactionDetailResponseSchema`) so an older
 * mobile build parses and simply renders less.
 *
 * Internal identifiers (merchant_entity_id, counterparty_entity_id,
 * plaid_transaction_id) are deliberately NOT exposed — meaningful to the
 * query layer, meaningless to a user.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getRecurringMerchantBadges } from "@/lib/recurring";
import { resolvePlanTier } from "@/lib/billing/tier";
import { decryptAccountMask } from "@/lib/encryption";
import { r2Url } from "@/lib/r2-public-url";
import { logger } from "@/lib/log";
import type { TransactionDetailResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "transactions.detail" });

/** Months of same-merchant history the detail surfaces aggregate over. */
export const MERCHANT_HISTORY_MONTHS = 12;
/** Recent same-merchant rows returned (excluding the transaction itself). */
const MERCHANT_HISTORY_RECENT = 5;

interface DetailRow {
  id:                       string;
  user_id:                  string;
  date:                     string;
  merchant_name:            string | null;
  merchant_name_normalized: string | null;
  name:                     string;
  amount_cents:             number;
  category_id:              string | null;
  category_source:          "system" | "rule" | "pfc" | "ai" | "user" | null;
  ai_confidence:            "high" | "medium" | "low" | null;
  account_id:               string;
  notes:                    string | null;
  pending:                  number;
  merchant_logo_url:        string | null;
  merchant_entity_id:       string | null;
  created_at:               string;
  excluded_from_rate:       number;
  is_manual:                number;
  location_city:            string | null;
  location_region:          string | null;
  location_country:         string | null;
  location_lat:             number | null;
  location_lon:             number | null;
  payment_channel:          string | null;
  enrichment_data:          string | null;
}

const DETAIL_COLUMNS = `id, user_id, date, merchant_name, merchant_name_normalized, name,
  amount_cents, category_id, category_source, ai_confidence, account_id, notes,
  pending, merchant_logo_url, merchant_entity_id, created_at, excluded_from_rate, is_manual,
  location_city, location_region, location_country, location_lat, location_lon,
  payment_channel, enrichment_data`;

/** Everything the enrichment_data JSON blob (migration 0140) can carry —
 *  parsed once per detail read and shared by the location/website/
 *  counterparties extractors below, rather than each re-parsing the string. */
interface ParsedEnrichmentBlob {
  address?:      string | null;
  storeNumber?:  string | null;
  website?:      string | null;
  counterparties?: Array<{ name?: string | null; type?: string | null; logoUrl?: string | null }>;
}

function parseEnrichmentBlob(enrichmentData: string | null): ParsedEnrichmentBlob | null {
  if (!enrichmentData) return null;
  try {
    return JSON.parse(enrichmentData) as ParsedEnrichmentBlob;
  } catch {
    return null;
  }
}

/** Small display-only counterparty list — e.g. distinguishing "DoorDash" the
 *  marketplace from "Burger King" the actual merchant. Capped at 3; this is
 *  purely additive display data and separate from merchant_entity_id /
 *  counterparty_entity_id, which still own rule-keying. */
function extractCounterparties(
  blob: ParsedEnrichmentBlob | null,
): TransactionDetailResponse["counterparties"] {
  if (!blob?.counterparties?.length) return null;
  const out = blob.counterparties
    .filter((c) => c.name)
    .slice(0, 3)
    .map((c) => ({ name: c.name as string, type: c.type ?? null, logoUrl: c.logoUrl ?? null }));
  return out.length > 0 ? out : null;
}

/** The date `MERCHANT_HISTORY_MONTHS` before today, as YYYY-MM-DD. */
function historyFloor(): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - MERCHANT_HISTORY_MONTHS);
  return d.toISOString().slice(0, 10);
}

async function resolveOwner(
  ownerId: string,
  env: CompoundEnv,
): Promise<NonNullable<TransactionDetailResponse["owner"]>> {
  try {
    const p = await env.DB_CORE
      .prepare(`SELECT full_name, avatar_r2_key FROM profiles WHERE id = ? LIMIT 1`)
      .bind(ownerId)
      .first<{ full_name: string | null; avatar_r2_key: string | null }>();
    return {
      id:        ownerId,
      name:      p?.full_name ?? "Household member",
      avatarUrl: p?.avatar_r2_key ? r2Url(p.avatar_r2_key) : null,
    };
  } catch {
    return { id: ownerId, name: "Household member", avatarUrl: null };
  }
}

/** Account name/mask/institution for the detail card. Single PK lookup.
 *  `mask` is encrypted at rest (field-level, lib/encryption.ts) — decrypt it
 *  exactly like the accounts-lite cache does, or the card renders the raw
 *  `enc:v1:…` ciphertext (the 2026-07-15 dev sighting). `decrypt` passes
 *  legacy plaintext through and degrades to the stored value on failure. */
async function loadAccount(
  env: CompoundEnv,
  accountId: string,
): Promise<TransactionDetailResponse["account"]> {
  const a = await env.DB_CORE
    .prepare(`SELECT id, name, mask, institution_name FROM accounts WHERE id = ? LIMIT 1`)
    .bind(accountId)
    .first<{ id: string; name: string; mask: string | null; institution_name: string | null }>();
  if (!a) return null;
  return {
    id: a.id,
    name: a.name,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
    institutionName: a.institution_name,
  };
}

/** Split breakdown with category names resolved from the v4 cache (which
 *  includes archived rows, so old splits still name their category). */
async function loadSplits(
  env: CompoundEnv,
  scope: HouseholdReadScope,
  txnId: string,
): Promise<NonNullable<TransactionDetailResponse["splits"]>> {
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, category_id, amount_cents, note
       FROM transaction_splits WHERE transaction_id = ? ORDER BY amount_cents DESC`,
    )
    .bind(txnId)
    .all<{ id: string; category_id: string | null; amount_cents: number; note: string | null }>();
  if (!results?.length) return [];
  const cats = await getCategoriesForScope(scope.userIds, env);
  const byId = new Map(cats.map((c) => [c.id, c]));
  return results.map((s) => {
    const c = s.category_id ? byId.get(s.category_id) : undefined;
    return {
      id:           s.id,
      categoryId:   s.category_id,
      categoryName: c?.name ?? null,
      categoryIcon: c?.icon ?? null,
      amountCents:  s.amount_cents,
      note:         s.note,
    };
  });
}

/** Transfer-pair membership: is this row one leg of a detected transfer?
 *  Confirmed beats suggested when both exist; rejected pairs never show. */
async function loadTransferPair(
  env: CompoundEnv,
  callerId: string,
  row: DetailRow,
): Promise<TransactionDetailResponse["transferPair"]> {
  const ledger = ledgerForUser(callerId, env);
  const pair = await ledger
    .prepare(
      `SELECT id, outflow_txn_id, inflow_txn_id, status
       FROM transfer_pairs
       WHERE (outflow_txn_id = ? OR inflow_txn_id = ?)
         AND status IN ('confirmed','suggested')
       ORDER BY CASE status WHEN 'confirmed' THEN 0 ELSE 1 END
       LIMIT 1`,
    )
    .bind(row.id, row.id)
    .first<{ id: string; outflow_txn_id: string | null; inflow_txn_id: string | null; status: "confirmed" | "suggested" }>();
  if (!pair) return null;

  const direction = pair.outflow_txn_id === row.id ? ("out" as const) : ("in" as const);
  const counterpartId = direction === "out" ? pair.inflow_txn_id : pair.outflow_txn_id;

  let counterpart: NonNullable<TransactionDetailResponse["transferPair"]>["counterpart"] = null;
  if (counterpartId) {
    const c = await ledger
      .prepare(
        `SELECT id, date, name, merchant_name, merchant_name_normalized, amount_cents, account_id
         FROM transactions WHERE id = ? LIMIT 1`,
      )
      .bind(counterpartId)
      .first<{
        id: string; date: string; name: string; merchant_name: string | null;
        merchant_name_normalized: string | null; amount_cents: number; account_id: string;
      }>();
    if (c) {
      const acct = await loadAccount(env, c.account_id).catch(() => null);
      counterpart = {
        id:          c.id,
        date:        c.date,
        name:        c.merchant_name_normalized || c.merchant_name || c.name,
        amountCents: c.amount_cents,
        accountName: acct ? `${acct.name}${acct.mask ? ` ••${acct.mask}` : ""}` : null,
      };
    }
  }
  return { id: pair.id, status: pair.status, direction, counterpart };
}

/** 12-month same-merchant rollup + recent rows, household-scoped. Prefers
 *  the indexed entity-id equality; falls back to a normalized-name match.
 *  Returns null when the row has no usable merchant identity (e.g. a raw
 *  manual entry) or when it's the merchant's only transaction. */
async function loadMerchantHistory(
  env: CompoundEnv,
  callerId: string,
  scope: HouseholdReadScope,
  row: DetailRow,
): Promise<TransactionDetailResponse["merchantHistory"]> {
  const merchantLabel = row.merchant_name_normalized || row.merchant_name;
  if (!row.merchant_entity_id && !merchantLabel) return null;

  const sc = householdScopeSql(scope, "user_id");
  const match = row.merchant_entity_id
    ? { clause: "merchant_entity_id = ?", bind: row.merchant_entity_id }
    : {
        clause: "UPPER(COALESCE(merchant_name_normalized, merchant_name)) = UPPER(?)",
        bind: merchantLabel!,
      };
  const floor = historyFloor();
  const ledger = ledgerForUser(callerId, env);

  const [agg, recent, monthly] = await Promise.all([
    ledger
      .prepare(
        `SELECT COUNT(*) AS cnt,
                SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) AS spend,
                MIN(date) AS first_date
         FROM transactions
         WHERE ${sc.whereClause} AND ${match.clause} AND date >= ?`,
      )
      .bind(...sc.binds, match.bind, floor)
      .first<{ cnt: number; spend: number | null; first_date: string | null }>(),
    ledger
      .prepare(
        `SELECT id, date, amount_cents, pending
         FROM transactions
         WHERE ${sc.whereClause} AND ${match.clause} AND date >= ? AND id != ?
         ORDER BY date DESC, id DESC LIMIT ${MERCHANT_HISTORY_RECENT}`,
      )
      .bind(...sc.binds, match.bind, floor, row.id)
      .all<{ id: string; date: string; amount_cents: number; pending: number }>(),
    // Per-month spend buckets for the mini-chart. Only months with activity
    // come back — clients zero-fill the window so gaps render as empty bars.
    ledger
      .prepare(
        `SELECT substr(date, 1, 7) AS month,
                SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) AS spend
         FROM transactions
         WHERE ${sc.whereClause} AND ${match.clause} AND date >= ?
         GROUP BY substr(date, 1, 7) ORDER BY month ASC`,
      )
      .bind(...sc.binds, match.bind, floor)
      .all<{ month: string; spend: number | null }>(),
  ]);

  const count = agg?.cnt ?? 0;
  if (count <= 1) return null; // its only appearance — nothing to say

  return {
    merchantLabel: merchantLabel ?? row.name,
    windowMonths:  MERCHANT_HISTORY_MONTHS,
    count,
    spendCents:    agg?.spend ?? 0,
    firstDate:     agg?.first_date ?? null,
    monthly: (monthly.results ?? []).map((m) => ({
      month:      m.month,
      spendCents: m.spend ?? 0,
    })),
    recent: (recent.results ?? []).map((r) => ({
      id:          r.id,
      date:        r.date,
      amountCents: r.amount_cents,
      pending:     r.pending === 1,
    })),
  };
}

/** Stored Plaid recurring stream matching this transaction's merchant —
 *  Plus tier only (base uses the heuristic badge). Same-account streams
 *  win; active (or pre-0124 NULL) and non-tombstoned only. */
async function loadRecurringStream(
  env: CompoundEnv,
  callerId: string,
  row: DetailRow,
): Promise<TransactionDetailResponse["recurringStream"]> {
  const merchant = row.merchant_name_normalized || row.merchant_name;
  if (!row.merchant_entity_id && !merchant) return null;

  const conds: string[] = [];
  const binds: unknown[] = [row.user_id];
  if (row.merchant_entity_id) { conds.push("merchant_entity_id = ?"); binds.push(row.merchant_entity_id); }
  if (merchant)               { conds.push("UPPER(merchant_name) = UPPER(?)"); binds.push(merchant); }

  const s = await ledgerForUser(callerId, env)
    .prepare(
      `SELECT frequency, average_amount_cents, last_amount_cents, next_date, last_date, status, stream_type
       FROM recurring_streams
       WHERE user_id = ? AND (${conds.join(" OR ")})
         AND status != 'TOMBSTONED' AND (is_active IS NULL OR is_active = 1)
       ORDER BY CASE WHEN account_id = ? THEN 0 ELSE 1 END, last_date DESC
       LIMIT 1`,
    )
    .bind(...binds, row.account_id)
    .first<{
      frequency: string; average_amount_cents: number; last_amount_cents: number;
      next_date: string | null; last_date: string | null; status: string; stream_type: "outflow" | "inflow";
    }>();
  if (!s) return null;
  return {
    frequency:          s.frequency,
    averageAmountCents: s.average_amount_cents,
    lastAmountCents:    s.last_amount_cents,
    nextDate:           s.next_date,
    lastDate:           s.last_date,
    status:             s.status,
    streamType:         s.stream_type,
  };
}

/**
 * Assemble the full detail payload for one transaction, household-scoped to
 * the caller. Returns null when the row doesn't exist or belongs outside the
 * caller's household (indistinguishable on purpose — no existence leak).
 */
export async function getTransactionDetail(
  env: CompoundEnv,
  callerId: string,
  id: string,
): Promise<TransactionDetailResponse | null> {
  const scope = await getHouseholdReadScope(callerId, env);
  const sc = householdScopeSql(scope, "user_id");

  const row = await ledgerForUser(callerId, env)
    .prepare(
      `SELECT ${DETAIL_COLUMNS} FROM transactions
       WHERE id = ? AND ${sc.whereClause} LIMIT 1`,
    )
    .bind(id, ...sc.binds)
    .first<DetailRow>();
  if (!row) return null;

  // Parsed once, shared by the location/website/counterparties fields below.
  const enrichmentBlob = parseEnrichmentBlob(row.enrichment_data);

  // Every enrichment is independent + best-effort; run the batch in parallel.
  const displayMerchant = (row.merchant_name ?? row.name).toLowerCase().trim();
  const [account, allCategories, splits, transferPair, merchantHistory, recurringBadges, tier, owner, rawAttachments] =
    await Promise.all([
      loadAccount(env, row.account_id).catch((err) => {
        log.warn("detail_account_failed", { id, err }); return null;
      }),
      // Full (archived-inclusive) list — resolves the row's category AND
      // feeds the receipt-suggestion math (active subset) below.
      getCategoriesForScope(scope.userIds, env).catch((err) => {
        log.warn("detail_category_failed", { id, err });
        return [] as Awaited<ReturnType<typeof getCategoriesForScope>>;
      }),
      loadSplits(env, scope, id).catch((err) => {
        log.warn("detail_splits_failed", { id, err }); return [];
      }),
      loadTransferPair(env, callerId, row).catch((err) => {
        log.warn("detail_transfer_failed", { id, err }); return null;
      }),
      loadMerchantHistory(env, callerId, scope, row).catch((err) => {
        log.warn("detail_history_failed", { id, err }); return null;
      }),
      getRecurringMerchantBadges(callerId, env).catch(() => [] as string[]),
      resolvePlanTier(callerId, env).catch(() => "base" as const),
      row.user_id !== callerId ? resolveOwner(row.user_id, env) : Promise.resolve(undefined),
      (async () => {
        const { listAttachments } = await import("@/lib/transactions/attachments");
        return listAttachments(env, id);
      })().catch((err) => {
        log.warn("detail_attachments_failed", { id, err });
        return [] as import("@/lib/transactions/attachments").AttachmentMeta[];
      }),
    ]);

  const categoryRow = row.category_id ? allCategories.find((x) => x.id === row.category_id) : undefined;
  const category = categoryRow
    ? { id: categoryRow.id, name: categoryRow.name, icon: categoryRow.icon, color: categoryRow.color }
    : null;

  // Receipt intelligence: derive per-attachment suggestions from the stored
  // extraction (pure math — the model ran at upload time). Offers only
  // ACTIVE categories, mirrors the picker contract.
  const attachments = await (async () => {
    try {
      const { buildAttachmentWire } = await import("@/lib/transactions/receipt-extract");
      const { pickerCategories } = await import("@/lib/categories-cache");
      const active = pickerCategories(allCategories);
      const txnCtx = {
        amountCents: row.amount_cents,
        categoryId: row.category_id,
        hasSplits: splits.length > 0,
      };
      return rawAttachments.map((a) => buildAttachmentWire(a, txnCtx, active));
    } catch (err) {
      log.warn("detail_attachment_wire_failed", { id, err });
      return rawAttachments.map((a) => ({
        id: a.id, filename: a.filename, contentType: a.contentType,
        sizeBytes: a.sizeBytes, createdAt: a.createdAt,
      }));
    }
  })();

  // Stored-stream enrichment is Plus-gated (mirrors the bills read path).
  const recurringStream =
    tier === "plus"
      ? await loadRecurringStream(env, callerId, row).catch((err) => {
          log.warn("detail_stream_failed", { id, err }); return null;
        })
      : null;

  return {
    id:           row.id,
    date:         row.date,
    merchantName: row.merchant_name,
    name:         row.name,
    amountCents:  row.amount_cents,
    categoryId:   row.category_id,
    accountId:    row.account_id,
    notes:        row.notes,
    pending:      row.pending === 1,
    logoUrl:      row.merchant_logo_url,
    createdAt:    row.created_at,
    excludedFromRate: row.excluded_from_rate === 1,
    isManual:     row.is_manual === 1,
    ...(owner ? { owner } : {}),
    merchantNameNormalized: row.merchant_name_normalized,
    categorySource: row.category_source,
    aiConfidence:   row.ai_confidence,
    account,
    category,
    splits,
    transferPair,
    isRecurring: recurringBadges.includes(displayMerchant),
    recurringStream,
    merchantHistory,
    attachments,
    location: (row.location_city || row.location_region || row.location_country
      || row.location_lat != null || row.location_lon != null
      || enrichmentBlob?.address || enrichmentBlob?.storeNumber)
      ? {
          city:        row.location_city,
          region:      row.location_region,
          country:     row.location_country,
          lat:         row.location_lat,
          lon:         row.location_lon,
          address:     enrichmentBlob?.address ?? null,
          storeNumber: enrichmentBlob?.storeNumber ?? null,
        }
      : null,
    paymentChannel: row.payment_channel,
    counterparties: extractCounterparties(enrichmentBlob),
    website: enrichmentBlob?.website ?? null,
  };
}

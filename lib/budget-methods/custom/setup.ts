/**
 * Custom method — client data layer (custom_method_client_setup,
 * custom_method_bucket_targets, custom_method_mappings in compound-core) and
 * the per-bucket month-spend aggregation against the ledger DBs.
 *
 * The client's bucket structure reads from template_snapshot — a JSON copy of
 * the coach's template taken at setup time (or at the latest per-client
 * override). Coach template edits never cascade onto existing clients, with
 * ONE exception: color_ramp is purely visual and IS read live when the
 * bucket id still exists on the template (specs/budget-methods.md, Sprint 4).
 *
 * Cross-DB shape mirrors the zero-based + 50/30/20 layers: mapping rows in
 * core, transaction amounts in the user's ledger DB, joined in JS.
 */

import { z } from "zod";
import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import {
  CUSTOM_COLOR_RAMPS,
  CUSTOM_TARGET_TYPES,
  type CustomColorRamp,
  type CustomTargetType,
} from "@/lib/budget-methods/types";
import type { CustomBucketRow, CustomTemplateRow } from "@/lib/budget-methods/custom/templates";

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for accompanying binds (mirrors lib/budget-methods/mapping.ts's
// IN_CHUNK; that constant isn't exported, so each call site keeps its own).
const MAPPING_ID_CHUNK = 90;

// ── Snapshot ────────────────────────────────────────────────────────────────

export const snapshotBucketSchema = z.object({
  id:                   z.string(),
  name:                 z.string(),
  description:          z.string().nullable().default(null),
  target_type:          z.enum(CUSTOM_TARGET_TYPES),
  target_value:         z.number().int().nullable().default(null),
  example_transactions: z.array(z.string()).default([]),
  color_ramp:           z.enum(CUSTOM_COLOR_RAMPS).catch("gray"),
  sort_order:           z.number().int().default(0),
  archived:             z.boolean().default(false),
  /** Where the bucket came from: 'template' = copied from the coach's live
   *  template (its id exists in custom_method_buckets), 'override' = added by
   *  a per-client override (exists ONLY in this snapshot — never compared
   *  against the live template by the stale-bucket check). Snapshots written
   *  before Gap 11 default to 'template'. */
  origin:               z.enum(["template", "override"]).default("template"),
});

export const templateSnapshotSchema = z.object({
  template_id: z.string(),
  name:        z.string(),
  description: z.string().nullable().default(null),
  buckets:     z.array(snapshotBucketSchema),
  snapshot_at: z.string(),
});

export type SnapshotBucket = z.infer<typeof snapshotBucketSchema>;
export type TemplateSnapshot = z.infer<typeof templateSnapshotSchema>;

/** Serialize a live template row into the snapshot shape stored per client.
 *  Archived buckets are excluded — new setups never see them. */
export function buildTemplateSnapshot(template: CustomTemplateRow): TemplateSnapshot {
  return {
    template_id: template.id,
    name:        template.name,
    description: template.description,
    buckets: template.buckets
      .filter((b) => !b.isArchived)
      .map((b) => snapshotBucketFromRow(b)),
    snapshot_at: new Date().toISOString(),
  };
}

export function snapshotBucketFromRow(b: CustomBucketRow): SnapshotBucket {
  return {
    id:                   b.id,
    name:                 b.name,
    description:          b.description,
    target_type:          b.targetType,
    target_value:         b.targetValue,
    example_transactions: b.exampleTransactions,
    color_ramp:           b.colorRamp,
    sort_order:           b.sortOrder,
    archived:             b.isArchived,
    origin:               "template",
  };
}

// ── Client setup ────────────────────────────────────────────────────────────

export interface CustomClientSetupRow {
  id: string;
  userId: string;
  templateId: string;
  snapshot: TemplateSnapshot;
  updatedAt: string;
}

export async function dbGetCustomClientSetup(
  db: D1Queryable,
  userId: string,
): Promise<CustomClientSetupRow | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, template_id, template_snapshot, updated_at
       FROM custom_method_client_setup WHERE user_id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ id: string; user_id: string; template_id: string; template_snapshot: string; updated_at: string }>();
  if (!row) return null;
  let raw: unknown;
  try { raw = JSON.parse(row.template_snapshot); } catch { return null; }
  const parsed = templateSnapshotSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    id:         row.id,
    userId:     row.user_id,
    templateId: row.template_id,
    snapshot:   parsed.data,
    updatedAt:  row.updated_at,
  };
}

/** Upsert the client's setup row (one per user) with a fresh snapshot. */
export async function dbUpsertCustomClientSetup(
  db: D1Queryable,
  userId: string,
  templateId: string,
  snapshot: TemplateSnapshot,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO custom_method_client_setup (id, user_id, template_id, template_snapshot)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         template_id       = excluded.template_id,
         template_snapshot = excluded.template_snapshot,
         updated_at        = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), userId, templateId, JSON.stringify(snapshot))
    .run();
}

// ── Bucket targets ──────────────────────────────────────────────────────────

export async function dbGetBucketTargets(
  db: D1Queryable,
  userId: string,
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(`SELECT bucket_id, target_value_cents FROM custom_method_bucket_targets WHERE user_id = ?`)
    .bind(userId)
    .all<{ bucket_id: string; target_value_cents: number }>();
  return new Map((results ?? []).map((r) => [r.bucket_id, r.target_value_cents]));
}

/** Clean replace of the client's personalized bucket targets in one batch. */
export async function dbReplaceBucketTargets(
  db: D1Queryable,
  userId: string,
  targets: Array<{ bucketId: string; targetValueCents: number }>,
): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM custom_method_bucket_targets WHERE user_id = ?`).bind(userId),
    ...targets.map((t) =>
      db
        .prepare(
          `INSERT INTO custom_method_bucket_targets (id, user_id, bucket_id, target_value_cents)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, t.bucketId, t.targetValueCents),
    ),
  ]);
}

// ── Mappings ────────────────────────────────────────────────────────────────

export type CustomMappingSource = "manual" | "ai" | "rule" | "override-recat";

/** Upsert a transaction→bucket mapping. A manual assign replaces any AI row
 *  (unique index on user_id+transaction_id). */
export async function dbUpsertCustomMapping(
  db: D1Queryable,
  userId: string,
  transactionId: string,
  bucketId: string,
  source: CustomMappingSource,
  confidence: number | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO custom_method_mappings (id, user_id, transaction_id, bucket_id, source, confidence)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, transaction_id) DO UPDATE SET
         bucket_id  = excluded.bucket_id,
         source     = excluded.source,
         confidence = excluded.confidence`,
    )
    .bind(crypto.randomUUID(), userId, transactionId, bucketId, source, confidence)
    .run();
}

/** Insert AI mappings without clobbering existing rows (manual always wins). */
export async function dbInsertAiCustomMappings(
  db: D1Queryable,
  userId: string,
  mappings: Array<{ transactionId: string; bucketId: string; confidence: number; source?: CustomMappingSource }>,
): Promise<void> {
  if (mappings.length === 0) return;
  await db.batch(
    mappings.map((m) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO custom_method_mappings (id, user_id, transaction_id, bucket_id, source, confidence)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, m.transactionId, m.bucketId, m.source ?? "ai", m.confidence),
    ),
  );
}

// ── Month spend ─────────────────────────────────────────────────────────────

export interface CustomTxn {
  id: string;
  merchant: string;
  amountCents: number;
  date: string;
  /** Bucket when mapped, null when awaiting AI/manual review. */
  bucketId: string | null;
  source: CustomMappingSource | null;
}

export interface CustomMonthSpend {
  /** bucketId → cents spent this month (mapped transactions only). */
  spentByBucket: Map<string, number>;
  /** bucketId → mapped transaction count this month. */
  countByBucket: Map<string, number>;
  /** Current-month spend transactions, newest first, mapped or not. */
  transactions: CustomTxn[];
  /** Subset of `transactions` with no bucket yet. */
  unmapped: CustomTxn[];
}

/**
 * Merge per-user CustomMonthSpend results (over a household's userIds) into one
 * household total: per-bucket cents + counts summed, transactions + unmapped
 * concatenated newest-first. Partner mappings are written with the OWNER's
 * snapshot bucket ids, so they sum into the owner's buckets directly.
 */
export function mergeCustomMonthSpend(spends: CustomMonthSpend[]): CustomMonthSpend {
  const spentByBucket = new Map<string, number>();
  const countByBucket = new Map<string, number>();
  const transactions: CustomTxn[] = [];
  const unmapped: CustomTxn[] = [];
  for (const s of spends) {
    for (const [id, cents] of s.spentByBucket) spentByBucket.set(id, (spentByBucket.get(id) ?? 0) + cents);
    for (const [id, n] of s.countByBucket) countByBucket.set(id, (countByBucket.get(id) ?? 0) + n);
    transactions.push(...s.transactions);
    unmapped.push(...s.unmapped);
  }
  const byDateDesc = (a: CustomTxn, b: CustomTxn) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  transactions.sort(byDateDesc);
  unmapped.sort(byDateDesc);
  return { spentByBucket, countByBucket, transactions, unmapped };
}

/**
 * Current-month per-bucket spend for a set of custom-method users. Spend rows
 * are cash-flow charges (amount_cents > 0, standard transfer exclusion).
 * Roster reads are cross-tenant: routed via the first user's ledger store,
 * same as lib/coach/roster.ts. Keep ids per call ≤ 10 (D1 bound-param limit).
 */
export async function computeCustomSpendForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
): Promise<Map<string, CustomMonthSpend>> {
  const out = new Map<string, CustomMonthSpend>();
  if (userIds.length === 0) return out;
  for (const uid of userIds) {
    out.set(uid, {
      spentByBucket: new Map(),
      countByBucket: new Map(),
      transactions:  [],
      unmapped:      [],
    });
  }

  const ph = userIds.map(() => "?").join(",");
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  // Fetch the month's transactions FIRST (sequenced, not Promise.all'd with
  // the mapping read below): custom_method_mappings has no date column, so a
  // mapping read unbounded by the month reads the users' ENTIRE lifetime
  // mapping history on every dashboard/roster view even though only ids
  // present in this month's transactions are ever consumed below. Trade: this
  // loses the read/read overlap the old Promise.all got for free, in exchange
  // for a bounded mapping read — mirrors the chunk pattern in
  // lib/budget-methods/mapping.ts:151-169 (resolveTransactionMappings).
  const { results: txnResults } = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT id, user_id, COALESCE(merchant_name, name) AS merchant, amount_cents, date
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
       ORDER BY date DESC`,
    )
    .bind(...userIds, monthStart, ...cashExcl.binds)
    .all<{ id: string; user_id: string; merchant: string | null; amount_cents: number; date: string }>();
  const txns = txnResults ?? [];

  const mappingByUserTxn = new Map<string, { bucketId: string; source: CustomMappingSource }>();
  if (txns.length > 0) {
    const txnIds = txns.map((t) => t.id);
    // D1 binds ≤100 params — chunk with headroom for the leading user_id list.
    const idChunk = Math.max(1, MAPPING_ID_CHUNK - userIds.length);
    for (let i = 0; i < txnIds.length; i += idChunk) {
      const idsSlice = txnIds.slice(i, i + idChunk);
      const idPh = idsSlice.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT user_id, transaction_id, bucket_id, source
           FROM custom_method_mappings WHERE user_id IN (${ph}) AND transaction_id IN (${idPh})`,
        )
        .bind(...userIds, ...idsSlice)
        .all<{ user_id: string; transaction_id: string; bucket_id: string; source: CustomMappingSource }>();
      for (const m of results ?? []) {
        mappingByUserTxn.set(`${m.user_id}:${m.transaction_id}`, { bucketId: m.bucket_id, source: m.source });
      }
    }
  }

  for (const t of txns) {
    const entry = out.get(t.user_id);
    if (!entry) continue;
    const mapping = mappingByUserTxn.get(`${t.user_id}:${t.id}`) ?? null;
    const txn: CustomTxn = {
      id:          t.id,
      merchant:    t.merchant ?? "Unknown",
      amountCents: t.amount_cents,
      date:        t.date,
      bucketId:    mapping?.bucketId ?? null,
      source:      mapping?.source ?? null,
    };
    entry.transactions.push(txn);
    if (mapping) {
      entry.spentByBucket.set(mapping.bucketId, (entry.spentByBucket.get(mapping.bucketId) ?? 0) + t.amount_cents);
      entry.countByBucket.set(mapping.bucketId, (entry.countByBucket.get(mapping.bucketId) ?? 0) + 1);
    } else {
      entry.unmapped.push(txn);
    }
  }
  return out;
}

// ── Live-color cascade ──────────────────────────────────────────────────────

/**
 * Snapshot buckets with color_ramp refreshed from the live template when the
 * bucket id still exists there. Color is the ONE template field that cascades
 * to existing clients — it's purely visual and can't break categorization.
 */
export function bucketsWithLiveColors(
  snapshot: TemplateSnapshot,
  liveBuckets: CustomBucketRow[],
): SnapshotBucket[] {
  const liveRampById = new Map<string, CustomColorRamp>(liveBuckets.map((b) => [b.id, b.colorRamp]));
  return snapshot.buckets.map((b) => ({
    ...b,
    color_ramp: liveRampById.get(b.id) ?? b.color_ramp,
  }));
}

/** Effective $ target for a snapshot bucket: the client's personalized
 *  target wins; otherwise derive from the coach's target (percentage × income
 *  or the fixed amount). Untargeted buckets without a client target → null. */
export function effectiveTargetCents(
  bucket: Pick<SnapshotBucket, "id" | "target_type" | "target_value">,
  clientTargets: Map<string, number>,
  monthlyIncomeCents: number | null,
): number | null {
  const personal = clientTargets.get(bucket.id);
  if (personal !== undefined) return personal;
  if (bucket.target_type === "fixed_amount") return bucket.target_value;
  if (bucket.target_type === "percentage") {
    if (monthlyIncomeCents === null || bucket.target_value === null) return null;
    return Math.round((monthlyIncomeCents * bucket.target_value) / 100);
  }
  return null;
}

export type { CustomTargetType };

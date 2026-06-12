/**
 * Per-transaction budget-method mapping resolution (Gap 9).
 *
 * Answers "which method bucket/category is this transaction assigned to?"
 * for ANY of the four methods, in one place — used to stamp method context
 * (budgetMethod / bucketOrCategory / methodSpecificId) into the Vectorize
 * transaction-embedding metadata so semantic search can be scoped to the
 * user's method.
 *
 * Per-method semantics:
 *   • plan_ahead — no per-transaction mapping table; the bucket is INFERRED
 *     the same way the dashboards do it (computeMonthActualsForUsers): a
 *     normalized-merchant match against the user's fixed_bills → "Fixed
 *     bills", else "Day-to-day". methodSpecificId = the matched fixed_bill
 *     id (null for day-to-day).
 *   • zero_based — zero_based_transaction_mappings → category name.
 *   • fifty_thirty_twenty — fifty_thirty_twenty_mappings → bucket label.
 *   • custom — custom_method_mappings → bucket name from the client's
 *     template SNAPSHOT (archived buckets still resolve — historical
 *     mappings stay valid).
 *
 * A user with no resolved method returns null; a mapped method with an
 * unmapped transaction returns { method, bucketOrCategory: null, ... } so
 * the embedding still carries the method for scoped search.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { dbGetCustomClientSetup } from "@/lib/budget-methods/custom/setup";
import type { BudgetMethod, FiftyThirtyTwentyBucket } from "@/lib/budget-methods/types";

export interface TransactionMapping {
  method: BudgetMethod;
  /** The assigned bucket/category display name; null when unmapped. */
  bucketOrCategory: string | null;
  /** FK into the method's mapping table (or the matched fixed_bill id for
   *  plan_ahead); null when unmapped / inferred day-to-day. */
  methodSpecificId: string | null;
}

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for the leading user_id bind (see d1-bound-param memory).
const IN_CHUNK = 90;

const FIFTY_THIRTY_TWENTY_LABELS: Record<FiftyThirtyTwentyBucket, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings",
};

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Batch form — resolves the user's method ONCE and maps every transaction id
 * in one or two grouped queries per method. Returns a Map keyed by
 * transaction id; ids absent from the Map belong to a user with no resolved
 * method (the single-id wrapper turns that into null).
 */
export async function resolveTransactionMappings(
  env: CompoundEnv,
  userId: string,
  transactionIds: string[],
): Promise<Map<string, TransactionMapping>> {
  const out = new Map<string, TransactionMapping>();
  if (transactionIds.length === 0) return out;

  const method = await resolveClientBudgetMethod(env, userId);
  if (!method) return out;

  // Default every id to "method known, not mapped" — per-method lookups
  // below overwrite the mapped ones.
  for (const id of transactionIds) {
    out.set(id, { method, bucketOrCategory: null, methodSpecificId: null });
  }

  switch (method) {
    case "plan_ahead": {
      // Bucket is inferred from a normalized-merchant match against the
      // user's fixed bills — identical to the dashboard's day-to-day split.
      const { results: bills } = await env.DB_CORE
        .prepare("SELECT id, merchant_name FROM fixed_bills WHERE user_id = ?")
        .bind(userId)
        .all<{ id: string; merchant_name: string }>();
      const billByMerchant = new Map<string, string>();
      for (const b of bills ?? []) {
        const norm = normalizeMerchant(b.merchant_name);
        if (norm) billByMerchant.set(norm, b.id);
      }

      const ledger = ledgerForUser(userId, env);
      for (const ids of chunk(transactionIds, IN_CHUNK)) {
        const ph = ids.map(() => "?").join(",");
        const { results } = await ledger
          .prepare(
            `SELECT id, COALESCE(merchant_name, name) AS merchant
             FROM transactions WHERE user_id = ? AND id IN (${ph})`,
          )
          .bind(userId, ...ids)
          .all<{ id: string; merchant: string | null }>();
        for (const r of results ?? []) {
          const billId = billByMerchant.get(normalizeMerchant(r.merchant)) ?? null;
          out.set(r.id, {
            method,
            bucketOrCategory: billId ? "Fixed bills" : "Day-to-day",
            methodSpecificId: billId,
          });
        }
      }
      break;
    }

    case "zero_based": {
      for (const ids of chunk(transactionIds, IN_CHUNK)) {
        const ph = ids.map(() => "?").join(",");
        const { results } = await env.DB_CORE
          .prepare(
            `SELECT m.id, m.transaction_id, c.name
             FROM zero_based_transaction_mappings m
             JOIN zero_based_categories c ON c.id = m.category_id
             WHERE m.user_id = ? AND m.transaction_id IN (${ph})`,
          )
          .bind(userId, ...ids)
          .all<{ id: string; transaction_id: string; name: string }>();
        for (const r of results ?? []) {
          out.set(r.transaction_id, { method, bucketOrCategory: r.name, methodSpecificId: r.id });
        }
      }
      break;
    }

    case "fifty_thirty_twenty": {
      for (const ids of chunk(transactionIds, IN_CHUNK)) {
        const ph = ids.map(() => "?").join(",");
        const { results } = await env.DB_CORE
          .prepare(
            `SELECT id, transaction_id, bucket
             FROM fifty_thirty_twenty_mappings
             WHERE user_id = ? AND transaction_id IN (${ph})`,
          )
          .bind(userId, ...ids)
          .all<{ id: string; transaction_id: string; bucket: FiftyThirtyTwentyBucket }>();
        for (const r of results ?? []) {
          out.set(r.transaction_id, {
            method,
            bucketOrCategory: FIFTY_THIRTY_TWENTY_LABELS[r.bucket] ?? r.bucket,
            methodSpecificId: r.id,
          });
        }
      }
      break;
    }

    case "custom": {
      // Bucket names come from the client's SNAPSHOT, never the live
      // template — archived buckets still resolve so historical mappings
      // stay labelled.
      const setup = await dbGetCustomClientSetup(env.DB_CORE, userId);
      const bucketNames = new Map<string, string>(
        (setup?.snapshot.buckets ?? []).map((b) => [b.id, b.name]),
      );
      for (const ids of chunk(transactionIds, IN_CHUNK)) {
        const ph = ids.map(() => "?").join(",");
        const { results } = await env.DB_CORE
          .prepare(
            `SELECT id, transaction_id, bucket_id
             FROM custom_method_mappings
             WHERE user_id = ? AND transaction_id IN (${ph})`,
          )
          .bind(userId, ...ids)
          .all<{ id: string; transaction_id: string; bucket_id: string }>();
        for (const r of results ?? []) {
          out.set(r.transaction_id, {
            method,
            bucketOrCategory: bucketNames.get(r.bucket_id) ?? "Archived bucket",
            methodSpecificId: r.id,
          });
        }
      }
      break;
    }

    case "pay_yourself_first": {
      // PYF has NO transaction categories — that is the method (CLAUDE.md
      // rule). Every transaction keeps the default mapping
      // { method, bucketOrCategory: null, methodSpecificId: null } so the
      // embedding carries the method for scoped search and nothing else.
      break;
    }

    case "envelope": {
      // Envelope names resolve through the bucket row even when soft-deleted
      // (historical mappings stay labelled — "Archived envelope" only when
      // the row is gone entirely, which never happens by contract).
      for (const ids of chunk(transactionIds, IN_CHUNK)) {
        const ph = ids.map(() => "?").join(",");
        const { results } = await env.DB_CORE
          .prepare(
            `SELECT m.id, m.transaction_id, b.name
             FROM envelope_transaction_mappings m
             JOIN envelope_buckets b ON b.id = m.envelope_id
             WHERE m.user_id = ? AND m.transaction_id IN (${ph})`,
          )
          .bind(userId, ...ids)
          .all<{ id: string; transaction_id: string; name: string }>();
        for (const r of results ?? []) {
          out.set(r.transaction_id, { method, bucketOrCategory: r.name, methodSpecificId: r.id });
        }
      }
      break;
    }
  }

  return out;
}

/** Single-transaction convenience form (the Gap 9 contract signature). */
export async function resolveTransactionMapping(
  env: CompoundEnv,
  userId: string,
  transactionId: string,
): Promise<TransactionMapping | null> {
  const map = await resolveTransactionMappings(env, userId, [transactionId]);
  return map.get(transactionId) ?? null;
}

/**
 * Re-stamp the Vectorize embedding metadata for transactions whose method
 * mapping just changed (manual pill change, AI mapping pass, override
 * recategorization). Vectorize has no metadata-only update, so this
 * re-embeds — the embedded text is unchanged, so the 30-day gateway embed
 * cache absorbs the model call.
 *
 * Best-effort by design: callers fire-and-forget (`void … .catch`) — a
 * Vectorize outage must never fail a mapping write. Missing ledger rows
 * (deleted/archived transactions) are skipped silently.
 */
export async function refreshTransactionEmbeddings(
  env: CompoundEnv,
  userId: string,
  transactionIds: string[],
): Promise<void> {
  if (transactionIds.length === 0) return;

  const ledger = ledgerForUser(userId, env);
  const rows: Array<{ id: string; merchant: string; category_id: string | null; amount_cents: number; date: string }> = [];
  for (const ids of chunk(transactionIds, IN_CHUNK)) {
    const ph = ids.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(
        `SELECT id, COALESCE(merchant_name, name) AS merchant, category_id, amount_cents, date
         FROM transactions WHERE user_id = ? AND id IN (${ph})`,
      )
      .bind(userId, ...ids)
      .all<{ id: string; merchant: string; category_id: string | null; amount_cents: number; date: string }>();
    rows.push(...(results ?? []));
  }
  if (rows.length === 0) return;

  const catIds = [...new Set(rows.map((r) => r.category_id).filter((x): x is string => !!x))];
  const catNames = new Map<string, string>();
  for (const ids of chunk(catIds, IN_CHUNK)) {
    const ph = ids.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...ids)
      .all<{ id: string; name: string }>();
    for (const c of results ?? []) catNames.set(c.id, c.name);
  }

  const mappings = await resolveTransactionMappings(env, userId, rows.map((r) => r.id));
  const { upsertTransactionEmbeddings } = await import("@/lib/ai/embeddings");
  await upsertTransactionEmbeddings(
    rows.map((r) => {
      const m = mappings.get(r.id) ?? null;
      return {
        transactionId: r.id,
        userId,
        merchant: r.merchant,
        category: (r.category_id ? catNames.get(r.category_id) : null) ?? "Other",
        amount: r.amount_cents / 100,
        date: r.date,
        budgetMethod: m?.method ?? null,
        bucketOrCategory: m?.bucketOrCategory ?? null,
        methodSpecificId: m?.methodSpecificId ?? null,
      };
    }),
    env,
  );
}

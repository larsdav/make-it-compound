/**
 * /api/transactions/[id]
 *
 *   GET    — fetch the single-transaction DETAIL payload (household-scoped
 *            read; a sibling member's row carries `owner` for the
 *            attribution chip). Assembled by the shared
 *            lib/transactions/detail.ts helper — the same read the web
 *            /app/transactions/[id] page renders — and shaped by
 *            transactionDetailResponseSchema (all enrichments additive +
 *            optional, so older mobile builds keep parsing).
 *   PATCH  — update category and/or note. Body: { categoryId?, notes?,
 *            excludedFromRate?, createRule? }. `createRule: true` with a
 *            real categoryId additionally learns a household category_rule
 *            from the merchant and back-applies it — the mirror of the web
 *            "Make this a rule" / always-apply affordance (shared helper:
 *            lib/mutations/category-rule-learn.ts). Best-effort: a rule
 *            hiccup never fails the category change itself.
 *
 * The current web app uses Server Actions for these; this API mirror is
 * for mobile and any other non-Next.js client. Both eventually hit the
 * same D1 with the same WHERE-user_id contract.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { r2Url } from "@/lib/r2-public-url";
import { apiError, unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { dbLearnCategoryRuleAndBackApply } from "@/lib/mutations";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { logger } from "@/lib/log";
import type { TransactionResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.transactions.id" });

const idSchema = z.string().uuid();

const patchSchema = z.object({
  categoryId:       z.union([z.string().uuid(), z.null()]).optional(),
  notes:            z.string().max(2000).optional(),
  excludedFromRate: z.boolean().optional(),
  /** Learn a category_rule from this merchant and back-apply it (requires a
   *  non-null categoryId in the same request). */
  createRule:       z.boolean().optional(),
  // ── Manual-row core-field edits (2026-07-15) ─────────────────────────────
  // Owner-only + is_manual=1 only, via the shared
  // dbUpdateManualTransactionFields (same helper as the web Server Action —
  // specs/mobile-and-api.md). Amount is a positive dollars string + isIncome
  // flag, exactly like POST create; income stores negative.
  name:     z.string().min(1).max(200).optional(),
  date:     z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  amount:   z.string().regex(/^\d*\.?\d{0,2}$/).optional(),
  isIncome: z.boolean().optional(),
});

interface TransactionRow {
  id:           string;
  user_id:      string;
  date:         string;
  merchant_name: string | null;
  name:         string;
  amount_cents: number;
  category_id:  string | null;
  account_id:   string;
  notes:        string | null;
  pending:      number;
  merchant_logo_url: string | null;
  created_at:   string;
  excluded_from_rate: number;
  is_manual:    number;
}

const TXN_COLUMNS =
  `id, user_id, date, merchant_name, name, amount_cents, category_id,
   account_id, notes, pending, merchant_logo_url, created_at, excluded_from_rate, is_manual`;

/** Build the `owner` attribution object for a sibling member's row — name +
 *  absolute avatar URL (or null → initials). Best-effort: a profile-lookup
 *  miss falls back to a generic label rather than failing the request. */
async function resolveOwner(
  ownerId: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<NonNullable<TransactionResponse["owner"]>> {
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

function serialize(r: TransactionRow): TransactionResponse {
  return {
    id:           r.id,
    date:         r.date,
    merchantName: r.merchant_name,
    name:         r.name,
    amountCents:  r.amount_cents,
    categoryId:   r.category_id,
    accountId:    r.account_id,
    notes:        r.notes,
    pending:      r.pending === 1,
    logoUrl:      r.merchant_logo_url,
    createdAt:    r.created_at,
    excludedFromRate: r.excluded_from_rate === 1,
    isManual:     r.is_manual === 1,
  };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();

  // Household-scoped read: a member can open a sibling's transaction detail
  // (the list shows it). The write paths below gate per-field (metadata edits
  // allowed household-wide; delete owner-only via the client `owner` check).
  const { getTransactionDetail } = await import("@/lib/transactions/detail");
  const body = await getTransactionDetail(env, user.id, id);
  if (!body) return notFound("Transaction not found");

  // Method bucket (parity with the list route): the detail screen's manual
  // bucket picker needs the current assignment. Mapping rows persist under
  // the budget OWNER's user_id (Gap 2). Best-effort — never fails the GET.
  try {
    const { getMethodPageContext, framedMethod } = await import("@/lib/budget-methods/page-context");
    const methodCtx = await getMethodPageContext(env, user.id);
    const method = framedMethod(methodCtx);
    if (method === "zero_based" || method === "fifty_thirty_twenty" || method === "custom" || method === "envelope") {
      const { resolveTransactionMapping } = await import("@/lib/budget-methods/mapping");
      const m = await resolveTransactionMapping(env, methodCtx.budgetOwnerId, id);
      body.methodBucket = m?.bucketOrCategory ?? null;
      body.methodBucketId = m?.bucketOrCategoryId ?? null;
    }
  } catch (err) {
    log.warn("method_bucket_resolve_failed", { userId: user.id, err });
  }
  return NextResponse.json(body);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { categoryId, notes, excludedFromRate, createRule, name, date, amount, isIncome } = parsed.data;
  const hasMetadata = categoryId !== undefined || notes !== undefined || excludedFromRate !== undefined;
  const hasManualFields = name !== undefined || date !== undefined || amount !== undefined;
  if (!hasMetadata && !hasManualFields) {
    return badRequest("At least one field must be provided");
  }
  if (createRule && !categoryId) {
    return badRequest("createRule requires a non-null categoryId in the same request");
  }

  let manualAmountCents: number | undefined;
  if (amount !== undefined) {
    const cents = Math.round(parseFloat(amount || "0") * 100);
    if (!Number.isFinite(cents) || cents <= 0) return badRequest("Amount must be greater than zero");
    manualAmountCents = isIncome ? -cents : cents;
  }

  const env = await getEnvAsync();

  // Manual core-field edits run FIRST and fail the whole request on error —
  // never a half-applied PATCH where the note saved but the amount didn't.
  // Stable codes: 409 `has_splits`; a non-manual / non-owned row 404s
  // indistinguishably from a missing one (same no-leak rule as GET).
  if (hasManualFields) {
    const { dbUpdateManualTransactionFields } = await import("@/lib/mutations");
    let manualRes: Awaited<ReturnType<typeof dbUpdateManualTransactionFields>>;
    try {
      manualRes = await dbUpdateManualTransactionFields(env.DB_CORE, ledgerForUser(user.id, env), {
        userId: user.id,
        transactionId: id,
        name,
        date,
        amountCents: manualAmountCents,
      });
    } catch (err) {
      log.error("manual_edit_failed", { userId: user.id, transactionId: id, err });
      return serverError();
    }
    if ("error" in manualRes) {
      if (manualRes.error === "has_splits") {
        return apiError(409, "This transaction is split — remove the split before changing the amount.", { code: "has_splits" });
      }
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "transaction" });
      return notFound("Transaction not found");
    }
  }

  // Household edit scope: category / note / one-off are shared budget metadata
  // — any household member may set them on a sibling's row (matches the web
  // Server Action + the bulk route). Solo users collapse to `user_id = self`,
  // so this is byte-identical to the old owner-only behavior for them. DELETE
  // (below) is NOT household-expanded — it stays owner-only.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  // Build the partial UPDATE. The household scope is enforced regardless of
  // which columns the client wants to change. Skipped entirely for a
  // manual-fields-only PATCH (handled above, owner-scoped).
  const sets: string[] = [];
  const args: unknown[] = [];
  if (hasMetadata && categoryId !== undefined) {
    // Mirrors the web Server Action's inline UPDATE (both build their own SQL
    // here rather than calling a shared single-row helper — the old
    // dbUpdateTransactionCategory was deleted 2026-07-01 as dead code with no
    // production callers and a household-regression-prone bare `user_id = ?`
    // scope; see lib/mutations/transactions.ts). Assigning a real category is
    // an explicit user choice — bump confidence to 'high' and stamp
    // category_source='user' so a later AI sync won't overwrite it. Clearing
    // to null leaves both columns untouched (the CASE false branch).
    sets.push("category_id = ?");
    args.push(categoryId);
    sets.push("ai_confidence = CASE WHEN ? IS NOT NULL THEN 'high' ELSE ai_confidence END");
    args.push(categoryId);
    sets.push("category_source = CASE WHEN ? IS NOT NULL THEN 'user' ELSE category_source END");
    args.push(categoryId);
  }
  if (notes !== undefined)      { sets.push("notes = ?");       args.push(notes); }
  if (excludedFromRate !== undefined) {
    // Expense-only invariant (spec: transactions-and-categorization.md — "the
    // flag is expense-only (income can't be marked)"). Guard the FLAG per-column
    // via CASE, NOT the whole WHERE clause: this UPDATE can also carry a category
    // or note change, and those ARE valid on an income row, so a `WHERE ... AND
    // amount_cents > 0` would wrongly drop the whole edit. Mirrors
    // dbBulkSetExcludedFromRate's `amount_cents > 0` guard for single-row PATCH.
    sets.push("excluded_from_rate = CASE WHEN amount_cents > 0 THEN ? ELSE excluded_from_rate END");
    args.push(excludedFromRate ? 1 : 0);
  }
  if (hasMetadata) {
    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    args.push(id, ...sc.binds);

    try {
      const res = await ledgerForUser(user.id, env)
        .prepare(`UPDATE transactions SET ${sets.join(", ")} WHERE id = ? AND ${sc.whereClause}`)
        .bind(...args)
        .run();

      if ((res.meta?.changes ?? 0) === 0) {
        // Either the row doesn't exist OR it belongs to someone outside the
        // caller's household — same 404 for both so we don't leak existence.
        return notFound("Transaction not found");
      }
    } catch (err) {
      log.error("update_failed", { userId: user.id, transactionId: id, err });
      return serverError();
    }
  }

  void auditAction({
    userId:       user.id,
    action:       "transaction.update",
    resourceType: "transaction",
    resourceId:   id,
    success:      true,
    metadata:     { fields: Object.keys(parsed.data) },
  });

  // "Make this a rule" — learn a household category_rule from the merchant
  // and back-apply it across history (same shared helper as the web Server
  // Action). Best-effort by contract: a failure here never fails the PATCH.
  if (createRule && categoryId) {
    try {
      const src = await ledgerForUser(user.id, env)
        .prepare(
          `SELECT merchant_name, name, amount_cents,
                  merchant_entity_id, counterparty_entity_id
           FROM transactions WHERE id = ? AND ${sc.whereClause} LIMIT 1`,
        )
        .bind(id, ...sc.binds)
        .first<{
          merchant_name: string | null; name: string; amount_cents: number;
          merchant_entity_id: string | null; counterparty_entity_id: string | null;
        }>();
      if (src) {
        await dbLearnCategoryRuleAndBackApply(env.DB_CORE, ledgerForUser(user.id, env), user.id, env, {
          transactionId:        id,
          categoryId,
          rawMerchant:          (src.merchant_name ?? src.name) ?? "",
          amountCents:          src.amount_cents,
          entityId:             src.merchant_entity_id,
          counterpartyEntityId: src.counterparty_entity_id,
        });
      }
    } catch (err) {
      log.warn("rule_learn_failed", { userId: user.id, transactionId: id, err });
    }
  }

  // Category link (migration 0098): mirror the web Server Action — when the
  // budget's method has this ledger category linked to a bucket, the category
  // pick also assigns the bucket. Best-effort: never fails the PATCH.
  if (categoryId) {
    try {
      const { applyCategoryLinkForTransaction } = await import("@/lib/budget-methods/category-links");
      const { openWriteSession, flushBookmark } = await import("@/lib/db/server-session");
      const core = openWriteSession(env.DB_CORE);
      const linked = await applyCategoryLinkForTransaction(env, core, user.id, id, categoryId);
      if (linked) await flushBookmark(core);
    } catch (err) {
      log.warn("category_link_apply_failed", { userId: user.id, transactionId: id, err });
    }
  }

  // Mirror the web Server Action: a recategorization, note, or excluded-from-rate
  // change shifts recurring detection, savings-rate, and the dashboard cashflow/
  // prev-month aggregates, so bust the transaction-derived caches. Without this,
  // a mobile edit left those caches stale until their TTL — a web↔mobile parity gap.
  await invalidateRecurringCaches(user.id, env);

  if (categoryId !== undefined && categoryId !== null) {
    const { track } = await import("@/lib/analytics/track");
    track(env, "transaction_categorized", { userId: user.id, metadata: { surface: "api" } });
  }

  // Return the updated row so the client doesn't need a follow-up GET.
  const fresh = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT ${TXN_COLUMNS}
       FROM transactions WHERE id = ? AND ${sc.whereClause} LIMIT 1`,
    )
    .bind(id, ...sc.binds)
    .first<TransactionRow>();

  if (!fresh) return notFound("Transaction not found");
  const freshBody = serialize(fresh);
  if (fresh.user_id !== user.id) freshBody.owner = await resolveOwner(fresh.user_id, env);
  return NextResponse.json(freshBody);
}

// DELETE — manual-only. Mirrors the `deleteTransaction` Server Action;
// Plaid-synced rows (is_manual=0) are immutable from the user-facing API
// so a sync can never resurrect a deleted manual entry.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  let res;
  try {
    res = await ledgerForUser(user.id, env)
      .prepare(
        "DELETE FROM transactions WHERE id = ? AND user_id = ? AND is_manual = 1",
      )
      .bind(id, user.id)
      .run();
  } catch (err) {
    log.error("delete_failed", { userId: user.id, transactionId: id, err });
    return serverError();
  }
  if ((res.meta?.changes ?? 0) === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "transaction" });
    return notFound("Transaction not found");
  }
  void auditAction({
    userId:       user.id,
    action:       "transaction.delete",
    resourceType: "transaction",
    resourceId:   id,
    success:      true,
  });

  // Receipt cascade (0137) — mirrors the web deleteTransaction action.
  try {
    const { purgeAttachmentsForTransaction } = await import("@/lib/transactions/attachments");
    await purgeAttachmentsForTransaction(env, id);
  } catch (err) {
    log.warn("attachment_purge_failed", { transactionId: id, err });
  }

  // Deleting a manual transaction changes spend/income totals, so bust the
  // transaction-derived caches (recurring/bills/income + dashboard aggregates),
  // matching the web Server Action. Without this a mobile delete left them
  // stale until their TTL — a web↔mobile parity gap.
  await invalidateRecurringCaches(user.id, env);

  return NextResponse.json({ ok: true });
}

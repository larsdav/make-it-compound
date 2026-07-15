"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { loadRulesForScope, matchRule } from "@/lib/categories/match-rule";
import { resolveManualCategoryId, looksLikeTransfer } from "@/lib/transfers/auto-tag";
import { ensureSystemCategories } from "@/lib/categories/system";
import {
  canLearnRule,
  dbLearnCategoryRuleAndBackApply,
  dbBulkCategorize,
  dbBulkDelete,
  dbBulkSetExcludedFromRate,
  dbCreateManualTransaction,
  dbUpdateManualTransactionFields,
} from "@/lib/mutations";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isMultiCategoryRetailer } from "@/lib/merchants/variable-spend";
import { applyCategoryLinkForTransaction } from "@/lib/budget-methods/category-links";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { track } from "@/lib/analytics/track";
import { getDbs, log } from "./shared";
import { waitUntil } from "@/lib/cf-context";

/** Bulk-action id-list cap — matches MAX_IDS in the /api/transactions/bulk
 *  REST mirror. Defense in depth: the UI caps bulk selection at 50 rows and
 *  the shared lib/mutations helpers chunk internally at ≤90 ids/statement,
 *  but nothing previously stopped a forged request from sending an
 *  unbounded array to these Server Actions. */
const MAX_BULK_IDS = 500;

// ── Transactions ─────────────────────────────────────────────────────────────

export async function updateTransactionCategory(
  id: string,
  category_id: string | null,
  applyToAll: boolean = false,
) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (category_id !== null && !uuidSchema.safeParse(category_id).success) return { error: "Invalid category" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Household edit scope: category is shared budget metadata, so a member may
  // categorize a sibling's row (matches bulkUpdateTransactionCategory + the
  // REST PATCH). Solo users collapse to `user_id = self`.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  let rawMerchant = "";
  let amountCents = 0;
  let entityId:             string | null = null;
  let counterpartyEntityId: string | null = null;
  try {
    const txn = await ledger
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
    rawMerchant          = (txn?.merchant_name ?? txn?.name) ?? "";
    amountCents          = txn?.amount_cents ?? 0;
    entityId             = txn?.merchant_entity_id ?? null;
    counterpartyEntityId = txn?.counterparty_entity_id ?? null;

    // User just confirmed the category — bump confidence to 'high' AND
    // stamp category_source='user' so the UI knows this was an explicit
    // choice (no "Check category" badge, no "Make this a rule" pill).
    await ledger
      .prepare(
        `UPDATE transactions SET category_id = ?,
           ai_confidence   = CASE WHEN ? IS NOT NULL THEN 'high' ELSE ai_confidence END,
           category_source = CASE WHEN ? IS NOT NULL THEN 'user' ELSE category_source END,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${sc.whereClause}`,
      )
      .bind(category_id, category_id, category_id, id, ...sc.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Auto-learn: when the user moves a transaction to a real category, create
  // or replace a household-scoped category_rule and back-apply across the
  // household. The write path (entity-keyed vs legacy pattern-keyed, wire
  // amount binding) lives in the shared helper so the REST mirror
  // (`PATCH /api/transactions/[id]` with createRule) behaves identically.
  let ruleLearned = false;
  if (applyToAll && category_id && canLearnRule({ rawMerchant, entityId })) {
    try {
      ruleLearned = await dbLearnCategoryRuleAndBackApply(core, ledger, user.id, env, {
        transactionId:        id,
        categoryId:           category_id,
        rawMerchant,
        amountCents,
        entityId,
        counterpartyEntityId,
      });
    } catch {
      // Rule creation is best-effort — don't fail the user's category
      // change just because the rule write hit a hiccup.
    }
  }

  // Category link (migration 0098): when the budget's method has this ledger
  // category linked to a bucket, the category pick also assigns the bucket —
  // the single-dropdown contract. Best-effort: never fails the change.
  let methodAssigned: string | undefined;
  if (category_id) {
    try {
      const linked = await applyCategoryLinkForTransaction(env, core, user.id, id, category_id);
      if (linked) methodAssigned = linked.targetName;
    } catch {
      // Link application is an optimization — the lazy mapping pass covers it.
    }
  }

  // Recurring caches read merchant×month groupings; a recategorization
  // can change the icon/color shown alongside a recurring entry. Cheap
  // to bust here so the dashboard reflects the change on next render.
  await invalidateRecurringCaches(user.id, env);
  track(env, "transaction_categorized", { userId: user.id, metadata: { surface: "web" } });
  await flushBookmark(core, ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { methodAssigned, ruleLearned };
}

export async function updateTransactionNote(id: string, notes: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!z.string().max(500).safeParse(notes).success) return { error: "Note too long" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Notes are shared budget metadata — a household member may edit a sibling's.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  try {
    await ledger
      .prepare(
        `UPDATE transactions SET notes = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${sc.whereClause}`,
      )
      .bind(notes || null, id, ...sc.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  return {};
}

/**
 * Mark / unmark a transaction as a one-off excluded from the savings rate.
 *
 * A genuine emergency-fund spend (car repair, ER bill) is real spending in the
 * charts but shouldn't drag the trailing savings rate or the health score — see
 * migration 0067. The flag is read by `resolveGrossSavings` (analytics + reports
 * FI card), the weekly health-score cron, and — since 2026-06-12 — every
 * budget-judgment surface via `budgetSpendExclusionClause` (method dashboards,
 * the budget page's envelope math, threshold alerts); spending charts and
 * cash-flow aggregates still count it. Revalidates the surfaces those numbers
 * render on.
 */
export async function setTransactionExcludedFromRate(id: string, excluded: boolean) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // The one-off flag feeds the shared budget + savings rate — a household
  // member may set it on a sibling's row.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  let res;
  try {
    res = await ledger
      .prepare(
        // Expense-only invariant: income can never be marked a one-off (spec:
        // transactions-and-categorization.md — "the flag is expense-only";
        // mirrors dbBulkSetExcludedFromRate's `amount_cents > 0` guard). Guard
        // the FLAG per-row via CASE rather than the WHERE clause so an in-scope
        // income row still matches (updated_at bumps → changes>0) and therefore
        // does NOT fall into the 0-changes branch below and misfire the
        // cross-household anomaly signal on the caller's OWN row.
        `UPDATE transactions SET
           excluded_from_rate = CASE WHEN amount_cents > 0 THEN ? ELSE excluded_from_rate END,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${sc.whereClause}`,
      )
      .bind(excluded ? 1 : 0, id, ...sc.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if ((res.meta?.changes ?? 0) === 0) {
    // 0 rows ⇒ not the caller's and not a household sibling's — a real
    // cross-household probe, so keep the anomaly signal.
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "transaction" });
    return { error: "Transaction not found." };
  }
  void auditAction({
    userId:       user.id,
    action:       "transaction.exclude_from_rate",
    resourceType: "transaction",
    resourceId:   id,
    success:      true,
    metadata:     { excluded },
  });
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/analytics");
  revalidatePath("/app/reports");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

// ── Transactions (manual entry + bulk) ───────────────────────────────────────

/**
 * Ownership guard for manual-entry inputs (create + CSV/OFX import): every
 * id in `ids` must exist in `table` under one of the household's user_ids.
 * The manual forms offer HOUSEHOLD accounts/categories
 * (getAccountsLiteForScope / getActiveCategoriesForScope), so validation is
 * household-scoped to match. Without this, a forged request could attach
 * rows to another user's account or a category id outside the caller's
 * scope — the ids were previously written unchecked.
 *
 * `table` is a closed union literal (never user input), so the
 * interpolation is safe; all values are bound.
 */
async function allIdsOwnedByScope(
  env: Awaited<ReturnType<typeof getDbs>>["env"],
  table: "accounts" | "categories",
  ids: string[],
  scopeUserIds: string[],
): Promise<boolean> {
  if (ids.length === 0) return true;
  const found = new Set<string>();
  // D1 caps bound params at 100 — chunk the id list, leaving headroom for
  // the scope binds (same convention as apply-rules / cashflow exclusions).
  const CHUNK = 90 - scopeUserIds.length;
  const userPh = scopeUserIds.map(() => "?").join(",");
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const idPh = chunk.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(`SELECT id FROM ${table} WHERE id IN (${idPh}) AND user_id IN (${userPh})`)
      .bind(...chunk, ...scopeUserIds)
      .all<{ id: string }>();
    for (const r of results ?? []) found.add(r.id);
  }
  return ids.every((id) => found.has(id));
}

export type TransactionInput = {
  date: string;
  name: string;
  amount: string;
  category_id: string;
  account_id: string;
  notes: string;
  is_income: boolean;
};

const transactionInputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1).max(200),
  amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  category_id: z.string(),
  account_id: z.string(),
  notes: z.string().max(500),
  is_income: z.boolean(),
});

export async function createTransaction(input: TransactionInput) {
  if (!transactionInputSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  if (!input.account_id || !uuidSchema.safeParse(input.account_id).success) {
    return { error: "Pick an account before saving the transaction." };
  }

  // Ownership guards (household-scoped, matching the pickers that feed the
  // form). Stable codes for a future REST mirror — never rename.
  const scope = await getHouseholdReadScope(user.id, env);
  if (!(await allIdsOwnedByScope(env, "accounts", [input.account_id], scope.userIds))) {
    return { error: "That account wasn't found. Pick one of your accounts.", code: "account_not_found" };
  }
  if (input.category_id && !(await allIdsOwnedByScope(env, "categories", [input.category_id], scope.userIds))) {
    return { error: "That category wasn't found. Pick one of your categories.", code: "category_not_found" };
  }

  const amountCents = Math.round(parseFloat(input.amount || "0") * 100);
  const finalAmount = input.is_income ? -amountCents : amountCents;

  // Auto-tag transfer-shaped manual entries via the shared helper. Same
  // token set the heuristic pairing detector uses so the two paths agree
  // on what "looks like a transfer" means.
  const resolvedCategoryId = await resolveManualCategoryId(
    user.id,
    env,
    input.category_id || null,
    input.name,
    input.notes,
  );

  try {
    await dbCreateManualTransaction(ledger, {
      userId:      user.id,
      date:        input.date,
      name:        input.name,
      amountCents: finalAmount,
      categoryId:  resolvedCategoryId,
      accountId:   input.account_id,
      notes:       input.notes || null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  // Queue this merchant for Enrich if we haven't seen the description
  // before. Cache hit → no-op (INSERT OR IGNORE). Cache miss → placeholder
  // is enriched on the next daily drain so the manual row gains entity_id,
  // logo, clean name + propagated back via the drain's transactions UPDATE.
  waitUntil(
    import("@/lib/merchants/intelligence")
      .then(({ ensurePlaceholder }) => ensurePlaceholder(input.name, env))
      .catch(() => undefined),
  );

  void auditAction({ userId: user.id, action: "transaction.create", resourceType: "transaction", success: true });
  // A manual entry (possibly backdated into a closed month) changes the
  // dashboard cash-flow / prev-3-month aggregates — bust the transaction-
  // derived dashboard + recurring caches.
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function deleteTransaction(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  let res;
  try {
    res = await ledger
      .prepare(
        "DELETE FROM transactions WHERE id = ? AND user_id = ? AND is_manual = 1",
      )
      .bind(id, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if ((res.meta?.changes ?? 0) === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "transaction" });
    return { error: "Transaction not found." };
  }
  void auditAction({ userId: user.id, action: "transaction.delete", resourceType: "transaction", resourceId: id, success: true });
  // Receipt cascade (0137): a deleted manual row must not strand attachment
  // bytes/rows. Best-effort — the account-deletion sweep catches stragglers.
  try {
    const { purgeAttachmentsForTransaction } = await import("@/lib/transactions/attachments");
    await purgeAttachmentsForTransaction(env, id);
  } catch (err) {
    log.warn("attachment_purge_failed", { transactionId: id, err });
  }
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

const manualEditSchema = z.object({
  name:     z.string().min(1).max(200).optional(),
  date:     z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Positive dollars-and-cents string, same shape the create form sends. */
  amount:   z.string().regex(/^\d*\.?\d{0,2}$/).optional(),
  isIncome: z.boolean().optional(),
});

/**
 * Edit the core fields (name / date / amount) of a MANUAL transaction —
 * owner-only, is_manual=1 only, via the shared dbUpdateManualTransactionFields
 * (the REST PATCH calls the same helper — specs/mobile-and-api.md). Amount
 * arrives as a positive string + isIncome flag, exactly like create; income
 * stores negative. Amount edits are refused while splits exist
 * (`has_splits`) since the split rows would no longer sum to the parent.
 */
export async function updateManualTransaction(
  id: string,
  fields: z.infer<typeof manualEditSchema>,
) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const parsed = manualEditSchema.safeParse(fields);
  if (!parsed.success) return { error: "Invalid fields" };
  const { name, date, amount, isIncome } = parsed.data;

  let amountCents: number | undefined;
  if (amount !== undefined) {
    const cents = Math.round(parseFloat(amount || "0") * 100);
    if (!Number.isFinite(cents) || cents <= 0) return { error: "Enter an amount greater than zero." };
    amountCents = isIncome ? -cents : cents;
  }
  if (name === undefined && date === undefined && amountCents === undefined) return {};

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  let res: Awaited<ReturnType<typeof dbUpdateManualTransactionFields>>;
  try {
    res = await dbUpdateManualTransactionFields(core, ledger, {
      userId: user.id,
      transactionId: id,
      name,
      date,
      amountCents,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if ("error" in res) {
    if (res.error === "has_splits") {
      return { error: "This transaction is split — remove the split before changing the amount." };
    }
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "transaction" });
    return { error: "Transaction not found." };
  }

  void auditAction({
    userId: user.id,
    action: "transaction.update",
    resourceType: "transaction",
    resourceId: id,
    success: true,
    metadata: { fields: Object.keys(parsed.data), manualEdit: true },
  });
  // Amount/date shifts move recurring detection, savings rate, and the
  // dashboard cash-flow aggregates — same busting as delete.
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

/**
 * Confirm the AI's category guess for a transaction — write a rule (so
 * future syncs hit the user-confirmed mapping instead of re-rolling the
 * AI dice) and back-apply across the household. This is the "tap the
 * suggestion pill" path that turns silent AI categorization into a
 * visible trust event.
 *
 * Behavior matches updateTransactionCategory exactly — same pass-through
 * detection, same amount-bound rule writing — but the input is just a
 * transaction id (we read the current category_id off the row, no client
 * needs to pick anything).
 */
export async function confirmAiCategoryAsRule(id: string): Promise<{ ok: true } | { error: string }> {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));
  // Household-scoped: the approve pill shows on a sibling's row too, and
  // confirming is a categorization edit (allowed household-wide).
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  const txn = await ledger
    .prepare(`SELECT category_id, merchant_name, name FROM transactions WHERE id = ? AND ${sc.whereClause} LIMIT 1`)
    .bind(id, ...sc.binds)
    .first<{ category_id: string | null; merchant_name: string | null; name: string }>();
  if (!txn?.category_id) return { error: "No category to confirm" };
  // Defer to the canonical path — same rule writes, same back-apply,
  // same pass-through amount-bound behavior. Idempotent for the row itself.
  const result = await updateTransactionCategory(id, txn.category_id, true);
  if (result && "error" in result && result.error) return { error: result.error };
  return { ok: true };
}

export async function bulkUpdateTransactionCategory(ids: string[], category_id: string | null) {
  if (!z.array(z.string().uuid()).min(1).max(MAX_BULK_IDS).safeParse(ids).success) return { error: "Invalid ids" };
  if (category_id !== null && !uuidSchema.safeParse(category_id).success) return { error: "Invalid category" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Scope matches the read scope used by /app/transactions (household-
  // expanded). The page lets a household member see partner-owned rows
  // in the bulk-select list; without the household scope here those
  // updates would silently no-op.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  try {
    // Shared helper — same SQL the /api/transactions/bulk `categorize` op
    // runs; chunks the id list internally so a bulk selection above D1's
    // ~100-bound-parameter-per-statement cap doesn't throw.
    await dbBulkCategorize(ledger, user.id, ids, category_id, sc.whereClause, sc.binds);
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Reused below for the rule-write existence check — kept separate from
  // dbBulkCategorize's own internal chunking (that helper re-derives its
  // own placeholders per chunk).
  const placeholders = ids.map(() => "?").join(",");

  // Auto-write entity-keyed rules for distinct merchants in the bulk
  // selection when category_id is non-null. The legacy "bulk spans many
  // merchants, so don't write rules" assumption is wrong now that
  // entity_id makes each rule precise: writing one rule per (entity,
  // counterparty) tuple is correct even across a heterogeneous bulk.
  //
  // We don't write pattern-keyed rules from bulk — those over-match more
  // easily and would let a single bulk action quietly retrain merchants
  // that just happened to be selected. Entity-keyed rules are precise
  // enough to opt in.
  let rulesWritten = 0;
  if (category_id) {
    try {
      const { householdId } = await getHouseholdKey(user.id, env);
      const { results: distinctEntities } = await ledger
        .prepare(
          // One representative merchant label per (entity, counterparty) tuple
          // so the everything-store guard below can normalize it. Every row for
          // a given merchant_entity_id is the same Plaid entity, so any label
          // normalizes to the same rule-key verdict; MIN(COALESCE(...)) just
          // makes the pick deterministic.
          `SELECT merchant_entity_id, counterparty_entity_id,
                  MIN(COALESCE(merchant_name, name)) AS merchant_label
           FROM transactions
           WHERE id IN (${placeholders}) AND ${sc.whereClause}
             AND merchant_entity_id IS NOT NULL
           GROUP BY merchant_entity_id, counterparty_entity_id`,
        )
        .bind(...ids, ...sc.binds)
        .all<{ merchant_entity_id: string; counterparty_entity_id: string | null; merchant_label: string | null }>();

      // Everything-stores (Amazon/eBay/Etsy/Walmart/Target) never get a
      // blanket rule (2026-06-18 contract) — one "Amazon → Groceries"
      // correction would mislabel every future Amazon order. The row updates
      // above already stuck; we just refuse to GENERALIZE them, mirroring the
      // single-row learner (lib/mutations/category-rule-learn.ts, which guards
      // the same isMultiCategoryRetailer set before its entity-keyed write).
      // Filter BEFORE the existence check so we never even look them up.
      const candidates = (distinctEntities ?? []).filter(
        (e) => !isMultiCategoryRetailer(normalizeMerchant(e.merchant_label)),
      );

      if (candidates.length > 0) {
        // Existence check batched as one row-value IN query per chunk
        // instead of one SELECT per candidate (was an N+1 — a bulk action
        // spanning many distinct merchants meant that many round-trips
        // here). Row-value IN costs 2 binds/pair; 45 pairs/chunk (90 binds)
        // + the single household/user scope bind stays comfortably under
        // D1's ~100 bound-parameter-per-statement cap. The unique partial
        // index idx_category_rules_scope_entity_unique guarantees at most
        // one row per (scope, entity_id, counterparty_entity_id) pair, so
        // there's no ambiguity to resolve across chunks.
        const pairKey = (entityId: string, cp: string) => `${entityId} ${cp}`;
        const existingIdByKey = new Map<string, string>();
        const PAIR_CHUNK = 45;
        for (let i = 0; i < candidates.length; i += PAIR_CHUNK) {
          const chunk = candidates.slice(i, i + PAIR_CHUNK);
          const pairPh = chunk.map(() => "(?,?)").join(",");
          const pairBinds = chunk.flatMap((e) => [e.merchant_entity_id, e.counterparty_entity_id ?? ""]);
          const stmt = householdId
            ? core
                .prepare(
                  `SELECT id, entity_id, counterparty_entity_id FROM category_rules
                   WHERE household_id = ?
                     AND (entity_id, COALESCE(counterparty_entity_id, '')) IN (${pairPh})`,
                )
                .bind(householdId, ...pairBinds)
            : core
                .prepare(
                  `SELECT id, entity_id, counterparty_entity_id FROM category_rules
                   WHERE user_id = ? AND household_id IS NULL
                     AND (entity_id, COALESCE(counterparty_entity_id, '')) IN (${pairPh})`,
                )
                .bind(user.id, ...pairBinds);
          const { results: existingRows } = await stmt.all<{
            id: string; entity_id: string; counterparty_entity_id: string | null;
          }>();
          for (const row of existingRows ?? []) {
            existingIdByKey.set(pairKey(row.entity_id, row.counterparty_entity_id ?? ""), row.id);
          }
        }

        const writes: D1PreparedStatement[] = [];
        for (const e of candidates) {
          const cpForUnique = e.counterparty_entity_id ?? "";
          const existingId = existingIdByKey.get(pairKey(e.merchant_entity_id, cpForUnique));
          if (existingId) {
            writes.push(
              core
                .prepare(`UPDATE category_rules SET category_id = ? WHERE id = ?`)
                .bind(category_id, existingId),
            );
          } else {
            writes.push(
              core
                .prepare(
                  `INSERT INTO category_rules
                     (id, user_id, household_id, pattern, pattern_normalized,
                      match_type, category_id, entity_id, counterparty_entity_id)
                   VALUES (?, ?, ?, ?, ?, 'contains', ?, ?, ?)`,
                )
                .bind(
                  crypto.randomUUID(), user.id, householdId,
                  // Pattern stays present (NOT NULL constraint) but is just a
                  // display placeholder — the entity_id is the lookup key.
                  e.merchant_entity_id, e.merchant_entity_id,
                  category_id, e.merchant_entity_id, e.counterparty_entity_id,
                ),
            );
          }
          rulesWritten++;
        }
        await core.batch(writes);
      }
    } catch {
      // Rule writes are best-effort; the row updates above already landed.
    }
  }

  void auditAction({
    userId: user.id,
    action: "transaction.bulk_update",
    resourceType: "transaction",
    success: true,
    metadata: { count: ids.length, rules_written: rulesWritten },
  });
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(core, ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { rules_written: rulesWritten };
}

export async function bulkDeleteTransactions(ids: string[]) {
  if (!z.array(z.string().uuid()).min(1).max(MAX_BULK_IDS).safeParse(ids).success) return { error: "Invalid ids" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  try {
    // Shared helper — same SQL the /api/transactions/bulk `delete` op runs
    // (owner-scoped, is_manual = 1 guard); chunks the id list internally so
    // a bulk selection above D1's ~100-bound-parameter cap doesn't throw.
    await dbBulkDelete(ledger, user.id, ids);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({ userId: user.id, action: "transaction.delete", resourceType: "transaction", success: true, metadata: { count: ids.length } });
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

/**
 * Bulk "mark as one-off" — flip `excluded_from_rate` for a selection.
 * Household-scoped (matches the single-row toggle + bulk categorize — one-off
 * is shared budget metadata) and expense-only: excluding income from the
 * savings rate would distort it the wrong way. Income rows are silently
 * skipped, so the returned `changed` count tells the UI how many applied.
 */
export async function bulkSetExcludedFromRate(ids: string[], excluded: boolean) {
  if (!z.array(z.string().uuid()).min(1).max(MAX_BULK_IDS).safeParse(ids).success) return { error: "Invalid ids" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  let changed: number;
  try {
    // Shared helper — same SQL the /api/transactions/bulk `exclude` op runs.
    changed = await dbBulkSetExcludedFromRate(ledger, user.id, ids, excluded, sc.whereClause, sc.binds);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "transaction.bulk_exclude_from_rate",
    resourceType: "transaction",
    success:      true,
    metadata:     { count: ids.length, excluded },
  });
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/analytics");
  revalidatePath("/app/reports");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { changed };
}

// ── Split Transactions ────────────────────────────────────────────────────────

export type SplitInput = { category_id: string | null; amount: string; note: string };

const splitSchema = z.object({
  category_id: z.string().uuid().nullable(),
  amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  note: z.string().max(200),
});

export async function splitTransaction(transactionId: string, splits: SplitInput[]) {
  if (!uuidSchema.safeParse(transactionId).success) return { error: "Invalid id" };
  if (!z.array(splitSchema).min(2).safeParse(splits).success) return { error: "Invalid splits" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Splitting is shared budget metadata, so a household member may split a
  // sibling's transaction. Authorize via the household read scope, then resolve
  // the OWNER's user_id — the split rows + the parent update must stay keyed to
  // the owner (who the row belongs to), not the caller who's editing it.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  const txn = await ledger
    .prepare(`SELECT amount_cents, user_id FROM transactions WHERE id = ? AND ${sc.whereClause} LIMIT 1`)
    .bind(transactionId, ...sc.binds)
    .first<{ amount_cents: number; user_id: string }>();
  if (!txn) return { error: "Transaction not found" };
  const ownerId = txn.user_id;

  // Server-side integrity check (the split editor disables save until the
  // legs balance, but the action must not trust the client): the legs'
  // cents must sum EXACTLY to the parent's absolute amount, or the
  // categorized total silently diverges from the real transaction. Stable
  // code `splits_sum_mismatch` for a future REST mirror — never rename.
  const splitCents = splits.map((s) => Math.round(parseFloat(s.amount || "0") * 100));
  const sumCents = splitCents.reduce((a, b) => a + b, 0);
  if (sumCents !== Math.abs(txn.amount_cents)) {
    return {
      error: "Split amounts must add up to the transaction total.",
      code:  "splits_sum_mismatch",
    };
  }

  try {
    // transaction_splits lives in compound-core, keyed to the txn owner.
    await core
      .prepare("DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?")
      .bind(transactionId, ownerId)
      .run();

    const sign = txn.amount_cents < 0 ? -1 : 1;
    await core.batch(
      splits.map((s, i) =>
        core
          .prepare(
            `INSERT INTO transaction_splits
               (id, transaction_id, user_id, category_id, amount_cents, note)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            transactionId,
            ownerId,
            s.category_id || null,
            splitCents[i]! * sign,
            s.note || null,
          ),
      ),
    );

    // Mark the transaction as split by nulling its category.
    await ledger
      .prepare("UPDATE transactions SET category_id = NULL WHERE id = ? AND user_id = ?")
      .bind(transactionId, ownerId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Splitting nulls the parent's category and re-buckets the amount across
  // split categories — both feed the dashboard prev-3-month / cash-flow
  // aggregates, so bust them.
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(core, ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  return {};
}

export async function unsplitTransaction(transactionId: string) {
  if (!uuidSchema.safeParse(transactionId).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  // Household-scoped so a member can unsplit a sibling's transaction (the split
  // rows are keyed to the owner; the IN clause matches any household member).
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  try {
    await core
      .prepare(`DELETE FROM transaction_splits WHERE transaction_id = ? AND ${sc.whereClause}`)
      .bind(transactionId, ...sc.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/transactions");
  return {};
}

// ── CSV Import ────────────────────────────────────────────────────────────────

export type CsvRow = { date: string; name: string; amount: string; is_income: boolean; account_id: string; category_id?: string };

export async function importTransactions(rows: CsvRow[]) {
  const parsed = z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    name: z.string().min(1).max(200),
    amount: z.string().regex(/^\d*\.?\d{0,2}$/),
    is_income: z.boolean(),
    account_id: z.string().uuid(),
    category_id: z.string().uuid().optional(),
  })).min(1).max(500).safeParse(rows);
  if (!parsed.success) return { error: "Invalid import data" };

  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Ownership guards (household-scoped, matching the import UI's account
  // picker + category mapping). Stable codes for a future REST mirror.
  const scope = await getHouseholdReadScope(user.id, env);
  const accountIds = Array.from(new Set((rows as CsvRow[]).map((r) => r.account_id)));
  if (!(await allIdsOwnedByScope(env, "accounts", accountIds, scope.userIds))) {
    return { error: "That account wasn't found. Pick one of your accounts.", code: "account_not_found" };
  }
  const explicitCategoryIds = Array.from(
    new Set((rows as CsvRow[]).map((r) => r.category_id).filter((c): c is string => !!c)),
  );
  if (!(await allIdsOwnedByScope(env, "categories", explicitCategoryIds, scope.userIds))) {
    return { error: "That category wasn't found. Pick one of your categories.", code: "category_not_found" };
  }

  // Canonical rule matching — the same loader + 4-pass matcher Plaid sync
  // and "Apply rules" use (lib/categories/match-rule.ts): pattern_normalized
  // keys, exact-amount binding, entity keys, pass-through gating, and
  // household-scoped rules. A previous inline fork read raw
  // pattern/match_type under user_id only and diverged from what sync
  // writes — single source of truth, keep all three surfaces on matchRule.
  const { householdId } = await getHouseholdKey(user.id, env);
  const rules = await loadRulesForScope(env.DB_CORE, user.id, householdId);

  // Pre-resolve every row's category (explicit → rule → transfer auto-tag
  // → null). Rule matching is in-memory/synchronous, so this pass is cheap
  // even for 500 rows. The transfer-category fallback used to go through
  // resolveManualCategoryId (→ ensureSystemCategories) PER ROW — for an
  // import full of transfer-shaped rows ("Transfer to savings" etc.) that
  // was up to 500 redundant 4-category SELECTs, previously run concurrently
  // via Promise.all, which could also race two rows into each inserting the
  // same system category. Resolve "Account transfer" at most ONCE, and only
  // if some row actually needs it.
  const rowResolutions = (rows as CsvRow[]).map((r) => {
    if (r.category_id) return { categoryId: r.category_id, needsTransfer: false };
    const cents = Math.round(parseFloat(r.amount || "0") * 100);
    // Match against the SIGNED stored amount — exact-amount rules are
    // learned from transactions.amount_cents (income negative).
    const hit = matchRule(
      {
        rawMerchant:          r.name,
        amountCents:          r.is_income ? -cents : cents,
        // Manual imports have no Plaid Enrich data at insert time; the
        // daily Enrich drain backfills entity ids later.
        entityId:             null,
        counterpartyEntityId: null,
      },
      rules,
    );
    const ruleCategoryId = hit?.categoryId ?? null;
    if (ruleCategoryId) return { categoryId: ruleCategoryId, needsTransfer: false };
    return { categoryId: null, needsTransfer: looksLikeTransfer(r.name, null) };
  });
  const needsTransferFallback = rowResolutions.some((r) => r.needsTransfer);
  // Best-effort, same fallback resolveManualCategoryId used per-row — a
  // lookup failure here must never block the import, it just leaves those
  // rows uncategorized.
  const accountTransferId = needsTransferFallback
    ? await ensureSystemCategories(user.id, env)
        .then((sys) => sys.accountTransferId)
        .catch(() => null)
    : null;
  const resolvedCategories: Array<string | null> = rowResolutions.map(
    (r) => r.categoryId ?? (r.needsTransfer ? accountTransferId : null),
  );

  try {
    await ledger.batch(
      (rows as CsvRow[]).map((r, i) => {
        const amountCents = Math.round(parseFloat(r.amount || "0") * 100);
        return ledger
          .prepare(
            `INSERT INTO transactions
               (id, user_id, account_id, date, name, merchant_name,
                amount_cents, category_id, pending, is_manual)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
          )
          .bind(
            crypto.randomUUID(),
            user.id,
            r.account_id,
            r.date,
            r.name,
            r.name,
            r.is_income ? -amountCents : amountCents,
            resolvedCategories[i] ?? null,
          );
      }),
    );
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Queue every distinct merchant for Enrich. Same fire-and-forget pattern
  // as Plaid sync — CSV-imported merchants get a Plaid Enrich pass on the
  // next daily drain so they pick up entity_id + logo + PFC. Batched here
  // (chunked db.batch() of INSERT OR IGNORE, mirroring exactly what
  // ensurePlaceholder itself writes — lib/merchants/intelligence.ts)
  // instead of one D1 round-trip per unique merchant, since a 500-row
  // import can have up to 500 distinct merchants. Chunked per the file's
  // ≤90-statements/batch convention; a per-chunk catch keeps one bad chunk
  // from blocking the rest, matching ensurePlaceholder's own best-effort,
  // never-blocks-the-caller contract.
  const uniqueNames = Array.from(new Set((rows as CsvRow[]).map((r) => r.name)));
  waitUntil(
    (async () => {
      const { merchantIdFor } = await import("@/lib/merchants/intelligence");
      const placeholderRows: Array<{ id: string; rawDescription: string; normalized: string }> = [];
      for (const name of uniqueNames) {
        const id = await merchantIdFor(name);
        if (!id) continue;
        const normalized = normalizeMerchant(name);
        if (!normalized) continue;
        placeholderRows.push({ id, rawDescription: name.slice(0, 500), normalized });
      }
      const CHUNK = 90;
      for (let i = 0; i < placeholderRows.length; i += CHUNK) {
        const chunk = placeholderRows.slice(i, i + CHUNK);
        await env.DB_CACHE
          .batch(
            chunk.map((p) =>
              env.DB_CACHE
                .prepare(
                  `INSERT OR IGNORE INTO merchant_intelligence
                     (id, raw_description, normalized_key, enrich_status)
                   VALUES (?, ?, ?, 'pending')`,
                )
                .bind(p.id, p.rawDescription, p.normalized),
            ),
          )
          .catch((err) => log.warn("ensure_placeholder_batch_failed", { err }));
      }
    })().catch(() => undefined),
  );

  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { imported: rows.length };
}

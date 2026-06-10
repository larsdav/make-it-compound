"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { resolveManualCategoryId } from "@/lib/transfers/auto-tag";
import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { track } from "@/lib/analytics/track";
import { getDbs } from "./shared";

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

  let rawMerchant = "";
  let amountCents = 0;
  let entityId:             string | null = null;
  let counterpartyEntityId: string | null = null;
  try {
    const txn = await ledger
      .prepare(
        `SELECT merchant_name, name, amount_cents,
                merchant_entity_id, counterparty_entity_id
         FROM transactions WHERE id = ? AND user_id = ? LIMIT 1`,
      )
      .bind(id, user.id)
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
         WHERE id = ? AND user_id = ?`,
      )
      .bind(category_id, category_id, category_id, id, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Auto-learn: when the user moves a transaction to a real category, create
  // or replace a household-scoped category_rule and back-apply across the
  // household. Two write paths, picked by what Enrich has populated:
  //
  //   1. ENTITY-KEYED (preferred). When merchant_entity_id is set, we write
  //      the rule with entity_id (+ counterparty_entity_id for pass-throughs).
  //      Future syncs match on Plaid's stable entity, not our regex-derived
  //      normalized string — robust across description jitter.
  //
  //   2. PATTERN-KEYED (legacy fallback). When the row hasn't been enriched
  //      yet, fall back to the migration-0019 (pattern_normalized, amount_cents)
  //      shape. The matcher reads both; whichever is set wins per its pass
  //      order (entity > pattern). On the next sync after enrich-drain the
  //      row picks up entity_id and the pattern rule becomes unreachable
  //      (which is fine — it stays as audit history).
  const normalizedKey = normalizeMerchant(rawMerchant);
  // Only payment-network wires (Venmo, Zelle, Cash App, PayPal, Apple
  // Cash) bind to amount — there a single merchant string covers rent,
  // daycare, gifts, and reimbursements, so the amount is the only thing
  // that distinguishes them. Retailers (Amazon, Walmart…) and ordinary
  // merchants get one merchant-wide rule. Avoids exploding category_rules
  // with one row per amount the user has ever seen at Walmart.
  const isWire        = isPaymentNetwork(normalizedKey);
  const ruleAmount    = isWire && amountCents !== 0 ? amountCents : null;
  const useEntityKey  = entityId != null;

  if (applyToAll && category_id && (useEntityKey || isUsableRuleKey(normalizedKey))) {
    try {
      const { householdId } = await getHouseholdKey(user.id, env);

      if (useEntityKey) {
        // Entity-keyed write. (scope, entity_id, counterparty_entity_id)
        // is the unique tuple — upsert by deleting any conflicting row
        // first, then inserting. SQLite has no INSERT … ON CONFLICT for
        // partial unique indexes that include COALESCE(), so we do this
        // in two steps.
        const cpForUnique = counterpartyEntityId ?? "";
        const existing = householdId
          ? await core
              .prepare(`SELECT id FROM category_rules
                        WHERE household_id = ? AND entity_id = ?
                          AND COALESCE(counterparty_entity_id, '') = ?
                        LIMIT 1`)
              .bind(householdId, entityId, cpForUnique)
              .first<{ id: string }>()
          : await core
              .prepare(`SELECT id FROM category_rules
                        WHERE user_id = ? AND (household_id IS NULL)
                          AND entity_id = ?
                          AND COALESCE(counterparty_entity_id, '') = ?
                        LIMIT 1`)
              .bind(user.id, entityId, cpForUnique)
              .first<{ id: string }>();

        if (existing) {
          await core
            .prepare(`UPDATE category_rules SET category_id = ?, match_type = 'contains' WHERE id = ?`)
            .bind(category_id, existing.id)
            .run();
        } else {
          await core
            .prepare(
              `INSERT INTO category_rules
                 (id, user_id, household_id, pattern, pattern_normalized,
                  match_type, category_id, entity_id, counterparty_entity_id)
               VALUES (?, ?, ?, ?, ?, 'contains', ?, ?, ?)`,
            )
            .bind(
              crypto.randomUUID(), user.id, householdId,
              rawMerchant.trim(), normalizedKey || rawMerchant.trim().toUpperCase(),
              category_id, entityId, counterpartyEntityId,
            )
            .run();
        }
      } else {
        // Legacy pattern-keyed path. Lookup keyed on (scope, pattern, amount)
        // per migration 0019. Pass-through merchants bind to the exact amount;
        // normal merchants use amount=NULL.
        const existing = householdId
          ? await core
              .prepare(`SELECT id FROM category_rules
                        WHERE household_id = ? AND pattern_normalized = ?
                          AND ((? IS NULL AND amount_cents IS NULL) OR amount_cents = ?)
                        LIMIT 1`)
              .bind(householdId, normalizedKey, ruleAmount, ruleAmount)
              .first<{ id: string }>()
          : await core
              .prepare(`SELECT id FROM category_rules
                        WHERE user_id = ? AND (household_id IS NULL)
                          AND pattern_normalized = ?
                          AND ((? IS NULL AND amount_cents IS NULL) OR amount_cents = ?)
                        LIMIT 1`)
              .bind(user.id, normalizedKey, ruleAmount, ruleAmount)
              .first<{ id: string }>();

        if (existing) {
          await core
            .prepare(`UPDATE category_rules SET category_id = ?, match_type = 'contains' WHERE id = ?`)
            .bind(category_id, existing.id)
            .run();
        } else {
          await core
            .prepare(
              `INSERT INTO category_rules
                 (id, user_id, household_id, pattern, pattern_normalized,
                  match_type, category_id, amount_cents)
               VALUES (?, ?, ?, ?, ?, 'contains', ?, ?)`,
            )
            .bind(crypto.randomUUID(), user.id, householdId, rawMerchant.trim(), normalizedKey, category_id, ruleAmount)
            .run();
        }
      }

      // Back-apply to every other matching transaction in the scope.
      //   • Entity-keyed: indexed match on (user_id, merchant_entity_id)
      //     and (when set) counterparty_entity_id. Replaces the prior
      //     LIKE-on-uppercased-merchant scan with an O(log n) lookup.
      //   • Pattern-keyed: fall back to the legacy LIKE scan.
      const scope = await getHouseholdReadScope(user.id, env);
      const sc = householdScopeSql(scope, "user_id");

      if (useEntityKey) {
        if (counterpartyEntityId) {
          await ledger
            .prepare(
              `UPDATE transactions SET category_id = ?,
                 ai_confidence = 'high',
                 category_source = 'rule',
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE ${sc.whereClause} AND id != ?
                 AND merchant_entity_id     = ?
                 AND counterparty_entity_id = ?`,
            )
            .bind(category_id, ...sc.binds, id, entityId, counterpartyEntityId)
            .run();
        } else {
          await ledger
            .prepare(
              `UPDATE transactions SET category_id = ?,
                 ai_confidence = 'high',
                 category_source = 'rule',
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE ${sc.whereClause} AND id != ?
                 AND merchant_entity_id = ?`,
            )
            .bind(category_id, ...sc.binds, id, entityId)
            .run();
        }
      } else {
        const likePattern = `%${normalizedKey}%`;
        if (isWire && ruleAmount !== null) {
          await ledger
            .prepare(
              `UPDATE transactions SET category_id = ?,
                 ai_confidence = 'high',
                 category_source = 'rule',
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE ${sc.whereClause} AND id != ?
                 AND amount_cents = ?
                 AND (UPPER(merchant_name) LIKE ? OR UPPER(name) LIKE ?)`,
            )
            .bind(category_id, ...sc.binds, id, ruleAmount, likePattern, likePattern)
            .run();
        } else {
          await ledger
            .prepare(
              `UPDATE transactions SET category_id = ?,
                 ai_confidence = 'high',
                 category_source = 'rule',
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE ${sc.whereClause} AND id != ?
                 AND (UPPER(merchant_name) LIKE ? OR UPPER(name) LIKE ?)`,
            )
            .bind(category_id, ...sc.binds, id, likePattern, likePattern)
            .run();
        }
      }
    } catch {
      // Rule creation is best-effort — don't fail the user's category
      // change just because the rule write hit a hiccup.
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
  return {};
}

export async function updateTransactionNote(id: string, notes: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!z.string().max(500).safeParse(notes).success) return { error: "Note too long" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  try {
    await ledger
      .prepare(
        `UPDATE transactions SET notes = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(notes || null, id, user.id)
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
 * FI card) and the weekly health-score cron; everything else still counts it.
 * Revalidates the surfaces those numbers render on.
 */
export async function setTransactionExcludedFromRate(id: string, excluded: boolean) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  let res;
  try {
    res = await ledger
      .prepare(
        `UPDATE transactions SET excluded_from_rate = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(excluded ? 1 : 0, id, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if ((res.meta?.changes ?? 0) === 0) {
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
  revalidatePath("/app");
  return {};
}

// ── Transactions (manual entry + bulk) ───────────────────────────────────────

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
    await ledger
      .prepare(
        `INSERT INTO transactions
           (id, user_id, date, name, merchant_name, amount_cents,
            category_id, account_id, notes, pending, is_manual)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        input.date,
        input.name,
        input.name,
        finalAmount,
        resolvedCategoryId,
        input.account_id,
        input.notes || null,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  // Queue this merchant for Enrich if we haven't seen the description
  // before. Cache hit → no-op (INSERT OR IGNORE). Cache miss → placeholder
  // is enriched on the next daily drain so the manual row gains entity_id,
  // logo, clean name + propagated back via the drain's transactions UPDATE.
  void import("@/lib/merchants/intelligence")
    .then(({ ensurePlaceholder }) => ensurePlaceholder(input.name, env))
    .catch(() => undefined);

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
  const txn = await ledger
    .prepare("SELECT category_id, merchant_name, name FROM transactions WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(id, user.id)
    .first<{ category_id: string | null; merchant_name: string | null; name: string }>();
  if (!txn?.category_id) return { error: "No category to confirm" };
  // Defer to the canonical path — same rule writes, same back-apply,
  // same pass-through amount-bound behavior. Idempotent for the row itself.
  const result = await updateTransactionCategory(id, txn.category_id, true);
  if (result && "error" in result && result.error) return { error: result.error };
  return { ok: true };
}

export async function bulkUpdateTransactionCategory(ids: string[], category_id: string | null) {
  if (!z.array(z.string().uuid()).min(1).safeParse(ids).success) return { error: "Invalid ids" };
  if (category_id !== null && !uuidSchema.safeParse(category_id).success) return { error: "Invalid category" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Scope matches the read scope used by /app/transactions (household-
  // expanded). The page lets a household member see partner-owned rows
  // in the bulk-select list; without the household scope here those
  // updates would silently no-op.
  const placeholders = ids.map(() => "?").join(",");
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  try {
    await ledger
      .prepare(
        `UPDATE transactions SET category_id = ?,
           ai_confidence   = CASE WHEN ? IS NOT NULL THEN 'high' ELSE ai_confidence END,
           category_source = CASE WHEN ? IS NOT NULL THEN 'user' ELSE category_source END
         WHERE id IN (${placeholders}) AND ${sc.whereClause}`,
      )
      .bind(category_id, category_id, category_id, ...ids, ...sc.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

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
          `SELECT DISTINCT merchant_entity_id, counterparty_entity_id
           FROM transactions
           WHERE id IN (${placeholders}) AND ${sc.whereClause}
             AND merchant_entity_id IS NOT NULL`,
        )
        .bind(...ids, ...sc.binds)
        .all<{ merchant_entity_id: string; counterparty_entity_id: string | null }>();

      for (const e of distinctEntities ?? []) {
        const cpForUnique = e.counterparty_entity_id ?? "";
        const existing = householdId
          ? await core
              .prepare(`SELECT id FROM category_rules
                        WHERE household_id = ? AND entity_id = ?
                          AND COALESCE(counterparty_entity_id, '') = ?
                        LIMIT 1`)
              .bind(householdId, e.merchant_entity_id, cpForUnique)
              .first<{ id: string }>()
          : await core
              .prepare(`SELECT id FROM category_rules
                        WHERE user_id = ? AND (household_id IS NULL)
                          AND entity_id = ?
                          AND COALESCE(counterparty_entity_id, '') = ?
                        LIMIT 1`)
              .bind(user.id, e.merchant_entity_id, cpForUnique)
              .first<{ id: string }>();

        if (existing) {
          await core
            .prepare(`UPDATE category_rules SET category_id = ? WHERE id = ?`)
            .bind(category_id, existing.id)
            .run();
        } else {
          await core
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
            )
            .run();
        }
        rulesWritten++;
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
  if (!z.array(z.string().uuid()).min(1).safeParse(ids).success) return { error: "Invalid ids" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const placeholders = ids.map(() => "?").join(",");
  try {
    await ledger
      .prepare(
        `DELETE FROM transactions
         WHERE id IN (${placeholders}) AND user_id = ? AND is_manual = 1`,
      )
      .bind(...ids, user.id)
      .run();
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
 * Owner-only (matches the single-row toggle, which the user already knows)
 * and expense-only: excluding income from the savings rate would distort it
 * the wrong way. Income rows + rows owned by another household member are
 * silently skipped, so the returned `changed` count tells the UI how many
 * actually applied.
 */
export async function bulkSetExcludedFromRate(ids: string[], excluded: boolean) {
  if (!z.array(z.string().uuid()).min(1).safeParse(ids).success) return { error: "Invalid ids" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const placeholders = ids.map(() => "?").join(",");
  let res;
  try {
    res = await ledger
      .prepare(
        `UPDATE transactions SET excluded_from_rate = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id IN (${placeholders}) AND user_id = ? AND amount_cents > 0`,
      )
      .bind(excluded ? 1 : 0, ...ids, user.id)
      .run();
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
  revalidatePath("/app");
  return { changed: res.meta?.changes ?? 0 };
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

  const txn = await ledger
    .prepare("SELECT amount_cents FROM transactions WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(transactionId, user.id)
    .first<{ amount_cents: number }>();
  if (!txn) return { error: "Transaction not found" };

  try {
    // transaction_splits lives in compound-core
    await core
      .prepare("DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?")
      .bind(transactionId, user.id)
      .run();

    const sign = txn.amount_cents < 0 ? -1 : 1;
    await core.batch(
      splits.map((s) =>
        core
          .prepare(
            `INSERT INTO transaction_splits
               (id, transaction_id, user_id, category_id, amount_cents, note)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            transactionId,
            user.id,
            s.category_id || null,
            Math.round(parseFloat(s.amount || "0") * 100) * sign,
            s.note || null,
          ),
      ),
    );

    // Mark the transaction as split by nulling its category.
    await ledger
      .prepare("UPDATE transactions SET category_id = NULL WHERE id = ? AND user_id = ?")
      .bind(transactionId, user.id)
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

  try {
    await core
      .prepare("DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?")
      .bind(transactionId, user.id)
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
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const rulesRes = await core
    .prepare("SELECT id, pattern, match_type, category_id FROM category_rules WHERE user_id = ?")
    .bind(user.id)
    .all<{ id: string; pattern: string; match_type: string; category_id: string }>();
  const rules = rulesRes.results ?? [];

  function matchRule(name: string): string | null {
    if (!rules.length) return null;
    const label = name.toLowerCase();
    for (const rule of rules) {
      const p = rule.pattern.toLowerCase();
      const m = rule.match_type === "exact" ? label === p : rule.match_type === "startsWith" ? label.startsWith(p) : label.includes(p);
      if (m) return rule.category_id;
    }
    return null;
  }

  // Pre-resolve every row's category (explicit → rule → transfer auto-tag
  // → null) in parallel so we can pack the batch in a single .batch() call.
  // resolveManualCategoryId only touches the DB when the row is missing a
  // category AND looks transfer-shaped, so the average row stays cheap.
  const resolvedCategories = await Promise.all(
    (rows as CsvRow[]).map((r) =>
      resolveManualCategoryId(
        user.id,
        env,
        r.category_id || matchRule(r.name) || null,
        r.name,
        null,
      ),
    ),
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

  // Queue every distinct merchant for Enrich. Same fire-and-forget
  // pattern as Plaid sync — CSV-imported merchants get a Plaid Enrich
  // pass on the next daily drain so they pick up entity_id + logo + PFC.
  const uniqueNames = Array.from(new Set((rows as CsvRow[]).map((r) => r.name)));
  void import("@/lib/merchants/intelligence")
    .then(({ ensurePlaceholder }) =>
      Promise.all(uniqueNames.map((n) => ensurePlaceholder(n, env))),
    )
    .catch(() => undefined);

  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { imported: rows.length };
}

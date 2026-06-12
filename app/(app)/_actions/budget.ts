"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey, sharedResourceWhere, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { dbCoverFromCategory, dbSetCategoryTarget, dbRemoveCategoryTarget } from "@/lib/mutations";
import { track } from "@/lib/analytics/track";
import { getDbs, log } from "./shared";

// ── Budget ───────────────────────────────────────────────────────────────────

const budgetItemSchema = z.object({
  category_id: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount_cents: z.number().int().min(0).max(100_000_00),
});

/**
 * Upsert budget rows. Budgets are household-shared when the caller is in
 * a household: anyone can update the row, and there is exactly one row
 * per (household, category, month). Solo users continue to use the legacy
 * (user_id, category_id, month) constraint.
 *
 * For households we manually do the upsert because the original UNIQUE
 * INDEX is on (user_id, category_id, month) — that constraint can't
 * deduplicate two members editing the same (household, category, month).
 * The lookup-then-update pattern below is the safest path until we add a
 * partial unique index on household rows in a future migration.
 */
export async function upsertBudgets(
  items: { category_id: string; month: string; amount_cents: number }[]
) {
  if (!z.array(budgetItemSchema).safeParse(items).success) return { error: "Invalid budget data" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  // Activation funnel: detect the user's first-ever budget row BEFORE the
  // upsert so we can fire onboarding_budget_created exactly once. Cheap
  // indexed count; budget saves are infrequent.
  let hadBudgets = true;
  try {
    const n = await core
      .prepare("SELECT COUNT(*) AS n FROM budgets WHERE user_id = ?")
      .bind(user.id)
      .first<{ n: number }>();
    hadBudgets = (n?.n ?? 0) > 0;
  } catch { /* funnel detection is best-effort */ }

  try {
    // Pre-compute the list of every household member id so we can find
    // pre-migration "orphan" rows where household_id IS NULL but user_id
    // belongs to another household member (the migration 0010 backfill
    // should have caught these, but be defensive: fall back to a search
    // across all household member ids).
    let householdUserIds: string[] = [user.id];
    if (householdId) {
      const { getHouseholdUserIds } = await import("@/lib/household");
      householdUserIds = await getHouseholdUserIds(user.id, env);
    }

    for (const i of items) {
      if (householdId) {
        // Look for an existing row covering this household + category + month.
        // Match either by household_id (post-migration rows) OR by any
        // household member's user_id (legacy rows that pre-date the
        // household). Update if so, otherwise insert with caller as creator.
        const idsPh = householdUserIds.map(() => "?").join(",");
        const existing = await core
          .prepare(
            `SELECT id FROM budgets
             WHERE category_id = ? AND month = ?
               AND (household_id = ? OR (household_id IS NULL AND user_id IN (${idsPh})))
             ORDER BY household_id DESC LIMIT 1`,
          )
          .bind(i.category_id, i.month, householdId, ...householdUserIds)
          .first<{ id: string }>();
        if (existing) {
          await core
            .prepare(
              `UPDATE budgets SET amount_cents = ?, household_id = ?,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id = ?`,
            )
            .bind(i.amount_cents, householdId, existing.id)
            .run();
        } else {
          await core
            .prepare(
              `INSERT INTO budgets (id, user_id, household_id, category_id, month, amount_cents)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .bind(crypto.randomUUID(), user.id, householdId, i.category_id, i.month, i.amount_cents)
            .run();
        }
      } else {
        await core
          .prepare(
            `INSERT INTO budgets (id, user_id, category_id, month, amount_cents)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, category_id, month) DO UPDATE SET
               amount_cents = excluded.amount_cents,
               updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(crypto.randomUUID(), user.id, i.category_id, i.month, i.amount_cents)
          .run();
      }
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "budget.upsert",
    resourceType: "budget",
    success:      true,
    metadata:     { count: items.length, months: [...new Set(items.map((i) => i.month))] },
  });
  track(env, "budget_category_edited", { userId: user.id, value: items.length });
  if (!hadBudgets) track(env, "onboarding_budget_created", { userId: user.id });
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

export async function copyLastMonthBudget(currentMonthStart: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentMonthStart)) return { error: "Invalid month" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const [year, mon] = currentMonthStart.split("-").map(Number) as [number, number];
  const prevDate = new Date(year, mon - 2, 1);
  const prevMonthStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}-01`;

  const { results: prevBudgets } = await core
    .prepare(`SELECT category_id, amount_cents, rollover FROM budgets WHERE ${scope.sql} AND month = ?`)
    .bind(...scope.binds, prevMonthStart)
    .all<{ category_id: string; amount_cents: number; rollover: number }>();
  if (!prevBudgets || prevBudgets.length === 0) return { error: "No budget found for last month." };

  // Reuse upsertBudgets so the household dedup logic is shared. (Amounts
  // only — see the rollover carry-forward below.)
  const result = await upsertBudgets(prevBudgets.map((b) => ({
    category_id:  b.category_id,
    month:        currentMonthStart,
    amount_cents: b.amount_cents,
  })));
  if (result.error) return result;

  // Preserve the rollover flag on copy. Without this, copying last month's
  // budget silently turns rollover OFF for every category — the new rows
  // default rollover=0 — so the "+$X carried" credit would never accrue
  // next month and the rollover feature would quietly break after any copy.
  const rolloverCatIds = prevBudgets.filter((b) => b.rollover === 1).map((b) => b.category_id);
  if (rolloverCatIds.length > 0) {
    try {
      const placeholders = rolloverCatIds.map(() => "?").join(", ");
      await core
        .prepare(
          `UPDATE budgets SET rollover = 1
           WHERE ${scope.sql} AND month = ? AND category_id IN (${placeholders})`,
        )
        .bind(...scope.binds, currentMonthStart, ...rolloverCatIds)
        .run();
    } catch {
      /* best-effort — amounts already copied; rollover flag is a bonus */
    }
  }
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return result;
}

/**
 * "Cover from another category" — pull budget dollars from one category to
 * another within the same month. Atomic: both budget rows update together,
 * and a `budget_reallocations` audit row is written for history.
 *
 * Requires both categories to have a budget row in the given month. The
 * source must have enough remaining (amount_cents - 0); we don't try to
 * validate "remaining" against actual spend because that's the user's
 * judgement call — they may want to move money even from a category that
 * looks spent.
 *
 * Household-scoped: a member can cover an overspent household category
 * from another household category. Member writes attribute to themselves
 * via `user_id` for the audit row.
 */
const coverInputSchema = z.object({
  month:               z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  from_category_id:    z.string().uuid(),
  to_category_id:      z.string().uuid(),
  amount_cents:        z.number().int().min(1).max(100_000_00),
  note:                z.string().max(200).optional(),
});

export async function coverFromCategory(input: {
  month: string;
  from_category_id: string;
  to_category_id: string;
  amount_cents: number;
  note?: string;
}) {
  if (!coverInputSchema.safeParse(input).success) return { error: "Invalid input" };
  if (input.from_category_id === input.to_category_id) {
    return { error: "Source and destination must differ." };
  }
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  // Look up both rows in scope. Either may be missing for "this month"
  // if the user hasn't budgeted that category yet.
  const [fromRow, toRow] = await Promise.all([
    core
      .prepare(`SELECT id, amount_cents FROM budgets
                WHERE ${scope.sql} AND category_id = ? AND month = ?
                LIMIT 1`)
      .bind(...scope.binds, input.from_category_id, input.month)
      .first<{ id: string; amount_cents: number }>(),
    core
      .prepare(`SELECT id, amount_cents FROM budgets
                WHERE ${scope.sql} AND category_id = ? AND month = ?
                LIMIT 1`)
      .bind(...scope.binds, input.to_category_id, input.month)
      .first<{ id: string; amount_cents: number }>(),
  ]);

  if (!fromRow) return { error: "Source category has no budget this month." };
  if (!toRow)   return { error: "Destination category has no budget this month." };
  if (fromRow.amount_cents < input.amount_cents) {
    return { error: "Source category doesn't have enough budgeted." };
  }

  try {
    // Budget moves live in compound-core; the audit row lands in
    // compound-audit (migration 0021), and D1 can't batch across DBs, so the
    // audit insert is a separate sequential write below (audit is
    // non-load-bearing). The move itself is a single atomic statement that
    // debits the source and credits the destination together, gated on the
    // source still having the funds — so a concurrent double-cover (two tabs,
    // two household members) can neither drive the source negative nor credit
    // the destination without a matching debit. See dbCoverFromCategory.
    const moved = await dbCoverFromCategory(core, fromRow.id, toRow.id, input.amount_cents);
    if ("insufficient" in moved) {
      return { error: "Source category doesn't have enough budgeted." };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  // Best-effort audit write to compound-audit. If it fails, the budget
  // move already succeeded; we log + move on. Pre-2021 this was the
  // 3rd statement in the same core.batch.
  try {
    await env.DB_AUDIT
      .prepare(
        `INSERT INTO budget_reallocations
           (id, user_id, household_id, month, from_category_id, to_category_id, amount_cents, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(), user.id, householdId, input.month,
        input.from_category_id, input.to_category_id, input.amount_cents,
        input.note ?? null,
      )
      .run();
  } catch (err) {
    log.warn("cover_from_category.audit_insert_failed", { userId: user.id, month: input.month, err });
  }

  void auditAction({
    userId:       user.id,
    action:       "budget.cover",
    resourceType: "budget",
    success:      true,
    metadata:     {
      month:             input.month,
      from_category_id:  input.from_category_id,
      to_category_id:    input.to_category_id,
      amount_cents:      input.amount_cents,
    },
  });

  await flushBookmark(core);
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function deleteBudget(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    await core
      .prepare(`DELETE FROM budgets WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "budget.delete",
    resourceType: "budget",
    resourceId:   id,
    success:      true,
  });
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

// ── Category targets / sinking funds (migration 0059) ───────────────────────

const categoryTargetSchema = z.object({
  category_id: z.string().min(1).max(64),
  target_cents: z.number().int().positive().max(100_000_000_00),
  target_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().max(140).nullable().optional(),
});

/** Create or update the sinking-fund target for a category (one per scope). */
export async function setCategoryTarget(input: {
  category_id: string;
  target_cents: number;
  target_date?: string | null;
  note?: string | null;
}) {
  const parsed = categoryTargetSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid target" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  try {
    await dbSetCategoryTarget(core, user.id, householdId, {
      categoryId:  parsed.data.category_id,
      targetCents: parsed.data.target_cents,
      targetDate:  parsed.data.target_date ?? null,
      note:        parsed.data.note ?? null,
    });
    void auditAction({
      userId:       user.id,
      action:       "budget.target_set",
      resourceType: "category_target",
      resourceId:   parsed.data.category_id,
      success:      true,
      metadata:     { target_cents: parsed.data.target_cents, target_date: parsed.data.target_date ?? null },
    });
    await flushBookmark(core);
    revalidatePath("/app/budget");
    return { ok: true };
  } catch {
    return { error: "Could not save target" };
  }
}

/** Remove a category's sinking-fund target. */
export async function removeCategoryTarget(categoryId: string) {
  if (!z.string().min(1).max(64).safeParse(categoryId).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  try {
    await dbRemoveCategoryTarget(core, user.id, householdId, categoryId);
    void auditAction({
      userId:       user.id,
      action:       "budget.target_removed",
      resourceType: "category_target",
      resourceId:   categoryId,
      success:      true,
    });
    await flushBookmark(core);
    revalidatePath("/app/budget");
    return { ok: true };
  } catch {
    return { error: "Could not remove target" };
  }
}

// ── Budget Rollover ───────────────────────────────────────────────────────────

export async function toggleBudgetRollover(budgetId: string, rollover: boolean) {
  if (!uuidSchema.safeParse(budgetId).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);
  try {
    await core
      .prepare(`UPDATE budgets SET rollover = ? WHERE id = ? AND ${scope.sql}`)
      .bind(rollover ? 1 : 0, budgetId, ...scope.binds)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "budget.rollover_toggled",
    resourceType: "budget",
    resourceId:   budgetId,
    success:      true,
    metadata:     { rollover },
  });
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

export async function getBudgetCategoryTransactions(
  categoryId: string,
  monthStart: string,
  monthEnd: string,
): Promise<{ data: { id: string; date: string; name: string; merchant_name: string | null; amount_cents: number }[]; error?: string }> {
  if (!uuidSchema.safeParse(categoryId).success) return { data: [], error: "Invalid category" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  try {
    const rows = await ledgerForUser(user.id, env)
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents
         FROM transactions
         WHERE ${sc.whereClause} AND category_id = ? AND date >= ? AND date <= ? AND amount_cents > 0
         ORDER BY amount_cents DESC, date DESC
         LIMIT 30`,
      )
      .bind(...sc.binds, categoryId, monthStart, monthEnd)
      .all<{ id: string; date: string; name: string; merchant_name: string | null; amount_cents: number }>();
    return { data: rows.results ?? [] };
  } catch (err) {
    return { data: [], error: toUserMessage(err) };
  }
}

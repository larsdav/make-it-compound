"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/auth/admin";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { encryptNote, encryptAccountMask } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { toUserMessage } from "@/lib/errors";
import { invalidateCategoriesForUser, invalidateCategoriesForHousehold } from "@/lib/categories-cache";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { getHouseholdKey, sharedResourceWhere, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { setRecurringOverride as setOverrideDb, clearRecurringOverride as clearOverrideDb, setRecurringFrequency as setFrequencyDb, setRecurringExpectedAmount as setExpectedAmountDb, setStaleSnoozed as setStaleSnoozedDb } from "@/lib/recurring-overrides";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { resolveGoalCurrentCents } from "@/lib/goals";
import { resolveManualCategoryId } from "@/lib/transfers/auto-tag";
import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";
import { loadRulesForScope, matchRule } from "@/lib/categories/match-rule";
import { FLOW_ROLES, transferKindForFlowRole, type FlowRole } from "@/lib/categories/flow-role";
import { requireRequestUser } from "@/lib/auth/request-user";
import { invalidateProfileCache } from "@/lib/subscription";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import {
  dbCreateAccount, dbRenameAccount, dbUpdateAccount, dbDeleteAccount,
  dbUpdateTransactionCategory, dbUpdateTransactionNote,
  dbCreateTransaction, dbDeleteTransaction,
  dbBulkCategorize, dbBulkDelete, dbSetTransactionExcludedFromRate,
  dbUpdateCategory, dbArchiveCategory,
  dbApplyRoundupToGoal, dbCreateGoal, dbUpdateGoal, dbDeleteGoal,
  dbUpsertNetWorthSnapshot, dbCoverFromCategory,
  dbGetPaySchedule, dbUpsertPaySchedule, dbDeletePaySchedule,
} from "@/lib/mutations";
import type { PayFrequency } from "@/lib/budget/pay-periods";

const log = logger.child({ module: "app.actions" });

// Resolve the bindings once per call. Done as a separate helper so we don't
// pay the cost on calls that exit early on validation errors.
// Each DB binding is wrapped in a write session (first-primary) so every
// write lands on the primary and the bookmark can be flushed to the cookie.
async function getDbs() {
  const env = await getEnvAsync();
  // core + audit are unsharded (they stay on D1 per docs/scale-roadmap.md), so
  // they're wrapped here up-front. The ledger is the one store that shards, so
  // its write-session must be opened per-user via the seam — callers that write
  // to the ledger resolve it locally: openWriteSession(ledgerForUser(userId, env)).
  return {
    core:   openWriteSession(env.DB_CORE),
    audit:  openWriteSession(env.DB_AUDIT),
    env,
  };
}

// ── Profile ──────────────────────────────────────────────────────────────────

export async function saveTimezone(timezone: string): Promise<void> {
  // Basic IANA format check — we trust the browser's Intl output, but never
  // write an arbitrary string from the client into the DB.
  if (!/^[A-Za-z_]+\/[A-Za-z_\/+\-]+$|^UTC$/.test(timezone)) return;
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  await core
    .prepare(
      `UPDATE profiles SET preferred_timezone = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    )
    .bind(timezone, user.id)
    .run();
  await invalidateProfileCache(env.KV_CACHE, user.id);
  await flushBookmark(core);
}

const money2dp = (label: string) =>
  z.string().regex(/^\d*\.?\d{0,2}$/, `${label} must be a number with up to 2 decimals`).optional();

/** "" / undefined → null; "12.34" → 1234 cents. */
function toCents(v: string | undefined): number | null {
  if (!v || !v.trim()) return null;
  return Math.round(parseFloat(v) * 100);
}

function anyPretaxProvided(input: {
  pretax_401k?: string; pretax_match?: string; pretax_hsa?: string; gross_income?: string;
}): boolean {
  return [input.pretax_401k, input.pretax_match, input.pretax_hsa, input.gross_income]
    .some((v) => typeof v === "string" && v.trim().length > 0);
}

const profileSchema = z.object({
  full_name: z.string().max(100, "Name must be 100 characters or fewer"),
  household_size: z.string().regex(/^\d*$/, "Household size must be a number"),
  monthly_income: z.string().regex(/^\d*\.?\d{0,2}$/, "Income must be a number with up to 2 decimals"),
  // Pre-tax paycheck buckets — see [[lib/savings/pretax]].
  pretax_401k: money2dp("401(k) contribution"),
  pretax_match: money2dp("Employer match"),
  pretax_hsa: money2dp("HSA contribution"),
  gross_income: money2dp("Gross income"),
});

export async function updateProfile(input: {
  full_name: string;
  household_size: string;
  monthly_income: string;
  pretax_401k?: string;
  pretax_match?: string;
  pretax_hsa?: string;
  gross_income?: string;
}) {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Partial<Record<keyof typeof input, string>> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof typeof input | undefined;
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    const first = Object.values(fieldErrors)[0] ?? "Invalid input";
    return { error: first, fieldErrors };
  }
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  try {
    await core
      .prepare(
        `UPDATE profiles SET
           full_name            = ?,
           household_size       = ?,
           monthly_income_cents = ?,
           pretax_401k_cents    = ?,
           pretax_match_cents   = ?,
           pretax_hsa_cents     = ?,
           gross_income_cents   = ?,
           pretax_source        = CASE WHEN ? THEN 'manual' ELSE pretax_source END,
           updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(
        input.full_name || null,
        input.household_size ? parseInt(input.household_size, 10) : null,
        input.monthly_income ? Math.round(parseFloat(input.monthly_income) * 100) : null,
        toCents(input.pretax_401k),
        toCents(input.pretax_match),
        toCents(input.pretax_hsa),
        toCents(input.gross_income),
        // Stamp source='manual' only when the user actually set a pre-tax value,
        // so a later Plaid-detected value isn't silently relabelled on a
        // name-only profile save.
        anyPretaxProvided(input) ? 1 : 0,
        user.id,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  // full_name is a cached profile column — bust so the sidebar/header reflect
  // the rename immediately.
  await invalidateProfileCache(env.KV_CACHE, user.id);
  await flushBookmark(core);
  void auditAction({ userId: user.id, action: "profile.update", resourceType: "profile", resourceId: user.id, success: true });
  revalidatePath("/app/settings");
  return {};
}

/**
 * Dismiss the dashboard "Get the most out of Compound" checklist. UI
 * preference only — no audit log entry needed. The checklist also
 * auto-hides once every step is complete, so this is for the user who
 * wants to clear it before finishing every step.
 */
export async function dismissGettingStarted(): Promise<void> {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  await core
    .prepare("UPDATE profiles SET getting_started_dismissed = 1 WHERE id = ?")
    .bind(user.id)
    .run();
  await flushBookmark(core);
  revalidatePath("/app");
}

/**
 * Permanently dismiss a one-time proactive hint for the calling user.
 * Idempotent — the PRIMARY KEY swallows a double-click. UI preference
 * only; no audit log entry. See `lib/hints.ts` for the key catalog.
 */
const hintKeySchema = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, "Invalid hint key");

export async function dismissHint(hintKey: string): Promise<void> {
  if (!hintKeySchema.safeParse(hintKey).success) return;
  const user = await requireRequestUser();
  const { core } = await getDbs();
  await core
    .prepare("INSERT OR IGNORE INTO user_hint_dismissals (user_id, hint_key) VALUES (?, ?)")
    .bind(user.id, hintKey)
    .run();
  await flushBookmark(core);
  revalidatePath("/app");
}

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
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

/**
 * Apply a round-up amount to a savings goal as a one-shot contribution.
 *
 * This does NOT move bank money — we have no banking ops. It just writes
 * a savings_goal_contributions row so the user sees their goal progress
 * advance. The framing on the dashboard is "if you'd rounded up everything
 * this week, you'd have saved $X — apply to a goal?" which is the
 * gamified-saving UX users love about Acorns without the banking complexity.
 */
const roundupSchema = z.object({
  goal_id:      z.string().uuid(),
  amount_cents: z.number().int().min(1).max(100_00),  // cap at $100/week sanity
});

export async function applyRoundupToGoal(input: { goal_id: string; amount_cents: number }) {
  if (!roundupSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const goal = await core
    .prepare(
      `SELECT id, household_id, target_amount_cents, current_amount_cents, archived_at
       FROM goals WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(input.goal_id, ...scope.binds)
    .first<{ id: string; household_id: string | null; target_amount_cents: number; current_amount_cents: number; archived_at: string | null }>();
  if (!goal || goal.archived_at) return { error: "Goal not found." };

  let completed: boolean;
  let newTotal: number;
  try {
    // D1DatabaseSession is structurally compatible with Pick<D1Database, "prepare" | "batch">.
    // TypeScript accepts this without casting because both types have the same method signatures.
    ({ completed, newTotal } = await dbApplyRoundupToGoal(
      core as unknown as Parameters<typeof dbApplyRoundupToGoal>[0],
      user.id, goal, input.amount_cents,
    ));
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   input.goal_id,
    success:      true,
    metadata:     { source: "roundup", amount_cents: input.amount_cents, completed },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  revalidatePath("/app");
  return { completed, newTotal };
}

// ── Goals ────────────────────────────────────────────────────────────────────

export type GoalInput = {
  name: string;
  type: string;
  target_amount: string;
  current_amount: string;
  target_date: string;
  account_id: string;
};

const goalSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.string().max(50),
  target_amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  current_amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  target_date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/),
  account_id: z.string(),
});

export async function createGoal(input: GoalInput) {
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  const goalId = crypto.randomUUID();
  try {
    await core
      .prepare(
        `INSERT INTO goals (id, user_id, household_id, name, type, target_amount_cents,
                            current_amount_cents, target_date, account_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      )
      .bind(
        goalId,
        user.id,
        householdId,
        input.name,
        input.type,
        Math.round(parseFloat(input.target_amount || "0") * 100),
        Math.round(parseFloat(input.current_amount || "0") * 100),
        input.target_date || null,
        input.account_id || null,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "goal.create",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     {
      name:               input.name,
      type:               input.type,
      target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
      target_date:        input.target_date || null,
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function updateGoal(id: string, input: GoalInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const res = await core
      .prepare(
        `UPDATE goals SET
           name                 = ?,
           type                 = ?,
           target_amount_cents  = ?,
           current_amount_cents = ?,
           target_date          = ?,
           account_id           = ?,
           updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${scope.sql}`,
      )
      .bind(
        input.name,
        input.type,
        Math.round(parseFloat(input.target_amount || "0") * 100),
        Math.round(parseFloat(input.current_amount || "0") * 100),
        input.target_date || null,
        input.account_id || null,
        id,
        ...scope.binds,
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Goal not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   id,
    success:      true,
    metadata:     {
      name:                input.name,
      type:                input.type,
      target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
      target_date:         input.target_date || null,
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function deleteGoal(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const res = await core
      .prepare(`DELETE FROM goals WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Goal not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "goal.delete",
    resourceType: "goal",
    resourceId:   id,
    success:      true,
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

// ── Debts ────────────────────────────────────────────────────────────────────

/**
 * Snapshot the outstanding balance of a household-visible account, scoped so a
 * caller can never snapshot an account they don't own. Returns abs(cents) (a
 * liability's outstanding amount is positive) or null if the account isn't
 * found — in which case the caller should drop the link, matching /api/goals.
 */
async function accountBalanceSnapshot(
  env: Awaited<ReturnType<typeof getEnvAsync>>,
  userId: string,
  accountId: string,
): Promise<number | null> {
  const readScope = await getHouseholdReadScope(userId, env);
  const aSc = householdScopeSql(readScope, "user_id");
  const acct = await env.DB_CORE
    .prepare(
      `SELECT current_balance_cents FROM accounts
       WHERE id = ? AND ${aSc.whereClause} LIMIT 1`,
    )
    .bind(accountId, ...aSc.binds)
    .first<{ current_balance_cents: number | null }>();
  if (!acct) return null;
  return acct.current_balance_cents != null ? Math.abs(acct.current_balance_cents) : null;
}

export type DebtInput = {
  name: string;
  type: string;
  balance: string;
  original_balance: string;
  apr: string;
  min_payment: string;
  payoff_strategy: string;
  account_id: string;
  // Freedom-classification override (migration 0074). "" / "auto" = classify by
  // type + APR; "payoff" = force into the debt-free countdown; "strategic" =
  // carry it / exclude from the countdown. Stored as NULL for "" and "auto".
  treatment?: string;
};

const debtSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.string().max(50),
  balance: z.string().regex(/^\d*\.?\d{0,2}$/),
  original_balance: z.string().regex(/^\d*\.?\d{0,2}$/),
  apr: z.string().regex(/^\d*\.?\d{0,4}$/),
  min_payment: z.string().regex(/^\d*\.?\d{0,2}$/),
  payoff_strategy: z.enum(["avalanche", "snowball", ""]),
  account_id: z.string(),
  treatment: z.enum(["auto", "payoff", "strategic", ""]).optional(),
});

// "" and "auto" both mean "no override" → store NULL so only an explicit
// payoff/strategic choice ever persists.
function debtTreatmentValue(treatment: string | undefined): string | null {
  return treatment === "payoff" || treatment === "strategic" ? treatment : null;
}

export async function createDebt(input: DebtInput) {
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  const debtId = crypto.randomUUID();
  // When linking to a real account, snapshot its current balance so the debt
  // card can track the live balance (see lib/debts.resolveDebtBalanceCents),
  // matching the account-linked behavior goals use.
  const startingBalanceCents = input.account_id
    ? await accountBalanceSnapshot(env, user.id, input.account_id)
    : null;
  try {
    await core
      .prepare(
        `INSERT INTO debts (id, user_id, household_id, name, type, balance_cents,
                            original_balance_cents, apr_basis_points,
                            min_payment_cents, payoff_strategy, account_id,
                            starting_balance_cents, treatment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        debtId,
        user.id,
        householdId,
        input.name,
        input.type,
        Math.round(parseFloat(input.balance || "0") * 100),
        Math.round(parseFloat(input.original_balance || "0") * 100),
        Math.round(parseFloat(input.apr || "0") * 100),
        Math.round(parseFloat(input.min_payment || "0") * 100),
        input.payoff_strategy || "avalanche",
        input.account_id || null,
        startingBalanceCents,
        debtTreatmentValue(input.treatment),
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "debt.create",
    resourceType: "debt",
    resourceId:   debtId,
    success:      true,
    metadata:     {
      name:            input.name,
      type:            input.type,
      balance_cents:   Math.round(parseFloat(input.balance || "0") * 100),
      payoff_strategy: input.payoff_strategy || "avalanche",
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function updateDebt(id: string, input: DebtInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  // Re-snapshot the linked account's balance whenever the debt is (re)linked
  // to an account, so live-balance tracking anchors to the current balance.
  // Unlinking clears the snapshot back to NULL.
  const startingBalanceCents = input.account_id
    ? await accountBalanceSnapshot(env, user.id, input.account_id)
    : null;

  try {
    const res = await core
      .prepare(
        `UPDATE debts SET
           name                    = ?,
           type                    = ?,
           balance_cents           = ?,
           original_balance_cents  = ?,
           apr_basis_points        = ?,
           min_payment_cents       = ?,
           payoff_strategy         = ?,
           account_id              = ?,
           starting_balance_cents  = ?,
           treatment               = ?,
           updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${scope.sql}`,
      )
      .bind(
        input.name,
        input.type,
        Math.round(parseFloat(input.balance || "0") * 100),
        Math.round(parseFloat(input.original_balance || "0") * 100),
        Math.round(parseFloat(input.apr || "0") * 100),
        Math.round(parseFloat(input.min_payment || "0") * 100),
        input.payoff_strategy || "avalanche",
        input.account_id || null,
        startingBalanceCents,
        debtTreatmentValue(input.treatment),
        id,
        ...scope.binds,
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Debt not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "debt.update",
    resourceType: "debt",
    resourceId:   id,
    success:      true,
    metadata:     {
      name:            input.name,
      type:            input.type,
      balance_cents:   Math.round(parseFloat(input.balance || "0") * 100),
      payoff_strategy: input.payoff_strategy || "avalanche",
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function deleteDebt(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);
  try {
    const res = await core
      .prepare(`DELETE FROM debts WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Debt not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "debt.delete",
    resourceType: "debt",
    resourceId:   id,
    success:      true,
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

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

// ── Net Worth Snapshots ───────────────────────────────────────────────────────

const netWorthSnapshotSchema = z.object({
  net_worth_cents: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00),
  assets_cents:    z.number().int().min(0).max(1_000_000_000_00),
  debts_cents:     z.number().int().min(0).max(1_000_000_000_00),
});

export async function upsertNetWorthSnapshot(net_worth_cents: number, assets_cents: number, debts_cents: number) {
  const parsed = netWorthSnapshotSchema.safeParse({ net_worth_cents, assets_cents, debts_cents });
  if (!parsed.success) return { error: "Invalid snapshot values" };
  const user = await requireRequestUser();
  const { core } = await getDbs();

  try {
    await dbUpsertNetWorthSnapshot(
      core as unknown as Parameters<typeof dbUpsertNetWorthSnapshot>[0],
      user.id,
      {
        netWorthCents: net_worth_cents,
        assetsCents:   assets_cents,
        debtsCents:    debts_cents,
      },
    );
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  return {};
}

// ── Pay schedule (Spec 3, Tier A) ─────────────────────────────────────────────

const payScheduleInputSchema = z.object({
  frequency:   z.enum(["weekly", "biweekly", "semimonthly", "monthly"]),
  anchorDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "anchorDate must be YYYY-MM-DD"),
  // Expected per-check take-home, cents. null/omitted = unknown.
  amountCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
});

export type PayScheduleInput = z.infer<typeof payScheduleInputSchema>;

export async function getPaySchedule() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  const schedule = await dbGetPaySchedule(core, user.id);
  return { schedule };
}

export async function savePaySchedule(input: PayScheduleInput) {
  const parsed = payScheduleInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid pay schedule" };
  const user = await requireRequestUser();
  const { core } = await getDbs();
  try {
    await dbUpsertPaySchedule(core, user.id, {
      frequency:   parsed.data.frequency as PayFrequency,
      anchorDate:  parsed.data.anchorDate,
      amountCents: parsed.data.amountCents ?? null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

export async function deletePaySchedule() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  try {
    await dbDeletePaySchedule(core, user.id);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

// ── Accounts ─────────────────────────────────────────────────────────────────

export type AccountInput = {
  name: string;
  institution_name: string;
  mask: string;
  type: string;
  subtype: string;
  current_balance: string;
  available_balance: string;
};

const accountSchema = z.object({
  name: z.string().min(1).max(100),
  institution_name: z.string().max(100),
  mask: z.string().max(10),
  type: z.string().max(50),
  subtype: z.string().max(50),
  current_balance: z.string().regex(/^-?\d*\.?\d{0,2}$/),
  available_balance: z.string().regex(/^-?\d*\.?\d{0,2}$/),
});

export async function createAccount(input: AccountInput) {
  if (!accountSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let id: string;
  try {
    id = await dbCreateAccount(core as unknown as Parameters<typeof dbCreateAccount>[0], user.id, {
      name:                 input.name,
      institutionName:      input.institution_name,
      mask:                 input.mask,
      type:                 input.type,
      subtype:              input.subtype,
      currentBalanceCents:  Math.round(parseFloat(input.current_balance || "0") * 100),
      availableBalanceCents: input.available_balance ? Math.round(parseFloat(input.available_balance) * 100) : null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.create",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     { name: input.name, type: input.type, subtype: input.subtype },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

/**
 * Rename ONLY — leaves balance/type/subtype untouched. Safe to call on
 * Plaid-linked accounts because the Plaid sync only writes balances, not
 * names. Use this when two Plaid accounts come back with the same default
 * name ("Credit Card" / "Credit Card") and the user wants to disambiguate.
 */
export async function renameAccount(id: string, name: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const trimmed = name.trim();
  if (!trimmed) return { error: "Name is required" };
  if (trimmed.length > 100) return { error: "Name must be 100 characters or fewer" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let changes: number;
  try {
    changes = await dbRenameAccount(core as unknown as Parameters<typeof dbRenameAccount>[0], user.id, id, trimmed);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found" };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     { renamed: true },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

export async function updateAccount(id: string, input: AccountInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!accountSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let changes: number;
  try {
    changes = await dbUpdateAccount(core as unknown as Parameters<typeof dbUpdateAccount>[0], user.id, id, {
      name:                 input.name,
      institutionName:      input.institution_name,
      mask:                 input.mask,
      type:                 input.type,
      subtype:              input.subtype,
      currentBalanceCents:  Math.round(parseFloat(input.current_balance || "0") * 100),
      availableBalanceCents: input.available_balance ? Math.round(parseFloat(input.available_balance) * 100) : null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found." };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     { name: input.name, type: input.type, subtype: input.subtype },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

export async function deleteAccount(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  const account = await core
    .prepare("SELECT name, type, subtype FROM accounts WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(id, user.id)
    .first<{ name: string; type: string; subtype: string | null }>();

  let changes: number;
  try {
    changes = await dbDeleteAccount(core as unknown as Parameters<typeof dbDeleteAccount>[0], user.id, id);
  } catch (err) {
    void auditAction({ userId: user.id, action: "account.delete", resourceType: "account", resourceId: id, success: false });
    return { error: toUserMessage(err) };
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found." };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.delete",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     account ? { name: account.name, type: account.type, subtype: account.subtype } : undefined,
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

// ── Investment holdings ───────────────────────────────────────────────────────
//
// User-entered fund/stock holdings attached to investment accounts. Drives
// the long-range projection card. No Plaid Investments dependency — shares
// + cost_basis are manual. Symbol is validated and the row is queued for
// FMP metric backfill via ensurePlaceholder.

export type HoldingInput = {
  account_id: string;
  symbol: string;
  shares: string;             // numeric string from the form
  cost_basis: string;         // numeric string, optional
};

const holdingSchema = z.object({
  account_id: z.string().uuid(),
  symbol:     z.string().min(1).max(20).regex(/^[A-Za-z0-9.\-]+$/),
  shares:     z.string().regex(/^\d*\.?\d{0,8}$/),
  cost_basis: z.string().regex(/^-?\d*\.?\d{0,2}$/),
});

export async function upsertHolding(input: HoldingInput) {
  const parsed = holdingSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return { error: `Invalid input — ${fieldErrors}` };
  }
  const shares = parseFloat(input.shares || "0");
  if (!(shares > 0)) return { error: "Shares must be greater than zero" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Confirm account belongs to user.
  const acct = await core
    .prepare("SELECT id, type FROM accounts WHERE id = ? AND user_id = ?")
    .bind(input.account_id, user.id)
    .first<{ id: string; type: string }>();
  if (!acct) return { error: "Account not found" };
  if (acct.type !== "investment") return { error: "Holdings can only be added to investment accounts" };

  const symbol = input.symbol.toUpperCase().trim();
  const costBasisCents = input.cost_basis
    ? Math.round(parseFloat(input.cost_basis) * 100)
    : null;
  const household = await getHouseholdKey(user.id, env);

  try {
    await ledger
      .prepare(
        `INSERT INTO account_holdings
           (id, user_id, household_id, account_id, symbol, shares, cost_basis_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, symbol) DO UPDATE SET
           shares           = excluded.shares,
           cost_basis_cents = excluded.cost_basis_cents,
           updated_at       = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        household.householdId,
        input.account_id,
        symbol,
        shares,
        costBasisCents,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Queue the symbol for fund-metrics backfill (priority=1 — user-requested),
  // then fetch metrics inline so the projection appears on the next render.
  // If the inline fetch fails, the daily drain cron will retry.
  await ensurePlaceholderForSymbol(symbol, env);
  await fetchAndStoreSymbolMetrics(symbol, env);

  // Now that the latest price is cached, recompute the parent account's
  // balance from sum(shares × price). Account balance auto-tracks holdings.
  await recomputeInvestmentBalance(user.id, input.account_id, env);
  await invalidateAccountsForUser(user.id, env);

  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   input.account_id,
    success:      true,
    metadata:     { holding_symbol: symbol },
  });
  await flushBookmark(ledger);
  revalidatePath("/app/accounts");
  revalidatePath("/app/retirement");
  return {};
}

export async function deleteHolding(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));
  // Capture account_id BEFORE delete so we can recompute its balance after.
  const row = await ledger
    .prepare("SELECT account_id FROM account_holdings WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(id, user.id)
    .first<{ account_id: string }>();
  if (!row) return { error: "Holding not found" };

  const res = await ledger
    .prepare("DELETE FROM account_holdings WHERE id = ? AND user_id = ?")
    .bind(id, user.id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return { error: "Holding not found" };

  await recomputeInvestmentBalance(user.id, row.account_id, env);
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/accounts");
  revalidatePath("/app/retirement");
  return {};
}

/**
 * Recompute an investment account's `current_balance_cents` from the sum
 * of its holdings × current price. Called after upsertHolding / deleteHolding
 * so the user sees their account balance reflect their positions without
 * manually entering the dollar amount.
 *
 * Holdings whose fund_metrics row has no `latest_price_cents` (Yahoo failed,
 * still pending) fall back to `cost_basis_cents` if available, else are
 * excluded from the sum.
 */
async function recomputeInvestmentBalance(
  userId: string,
  accountId: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  type Row = { symbol: string; shares: number; cost_basis_cents: number | null };
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT symbol, shares, cost_basis_cents
       FROM account_holdings
       WHERE user_id = ? AND account_id = ?`,
    )
    .bind(userId, accountId)
    .all<Row>();
  const holdings = results ?? [];

  // Look up cached prices for every symbol in one batch.
  const symbols = Array.from(new Set(holdings.map((h) => h.symbol)));
  let priceBySymbol = new Map<string, number>();
  if (symbols.length > 0) {
    const ph = symbols.map(() => "?").join(",");
    const { results: priceRows } = await env.DB_CACHE
      .prepare(
        `SELECT symbol, latest_price_cents FROM fund_metrics WHERE symbol IN (${ph})`,
      )
      .bind(...symbols)
      .all<{ symbol: string; latest_price_cents: number | null }>();
    priceBySymbol = new Map(
      (priceRows ?? [])
        .filter((r): r is { symbol: string; latest_price_cents: number } => r.latest_price_cents != null)
        .map((r) => [r.symbol, r.latest_price_cents]),
    );
  }

  let totalCents = 0;
  for (const h of holdings) {
    const price = priceBySymbol.get(h.symbol);
    if (price != null) {
      totalCents += Math.round(h.shares * price);
    } else if (h.cost_basis_cents != null) {
      // Cost-basis fallback when current price isn't cached yet
      totalCents += h.cost_basis_cents;
    }
    // else: skip — neither price nor cost basis available
  }

  await env.DB_CORE
    .prepare(
      `UPDATE accounts
         SET current_balance_cents = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ? AND type = 'investment' AND is_manual = 1`,
    )
    .bind(totalCents, accountId, userId)
    .run()
    .catch(() => undefined);
}

async function ensurePlaceholderForSymbol(
  symbol: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  const { ensurePlaceholder } = await import("@/lib/funds/intelligence");
  await ensurePlaceholder(symbol, env, { priority: 1 });
}

async function fetchAndStoreSymbolMetrics(
  symbol: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  if (!env.FMP_API_KEY) return;
  const { fetchSymbolMetrics } = await import("@/lib/funds/fmp");
  const result = await fetchSymbolMetrics(symbol, env);

  if (result.status === "ok" && result.metrics) {
    const m = result.metrics;
    await env.DB_CACHE
      .prepare(
        `UPDATE fund_metrics SET
           name = COALESCE(?, name),
           asset_type = COALESCE(?, asset_type),
           exchange = COALESCE(?, exchange),
           latest_price_cents = ?,
           cagr_10y_bps = ?,
           stdev_10y_bps = ?,
           fetch_status = 'ok',
           fetch_error = NULL,
           last_refreshed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE symbol = ?`,
      )
      .bind(
        m.name ?? null,
        m.assetType ?? null,
        m.exchange ?? null,
        m.latestPriceCents ?? null,
        m.cagr10yBps ?? null,
        m.stdev10yBps ?? null,
        symbol,
      )
      .run()
      .catch(() => undefined);
  } else if (result.status === "failed") {
    await env.DB_CACHE
      .prepare(
        `UPDATE fund_metrics SET
           fetch_status = 'failed',
           fetch_error = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE symbol = ? AND fetch_status = 'pending'`,
      )
      .bind(result.error ?? "unknown", symbol)
      .run()
      .catch(() => undefined);
  }
  // 'rate_limited' / 'disabled' → leave the row pending so the cron retries.
}

// ── Categories ────────────────────────────────────────────────────────────────

export type CategoryInput = {
  name: string;
  icon: string | null;
  color: string | null;
  is_income?: boolean;
  /** Cash-flow axis. 'transfer' excludes the category from every savings-rate /
   *  safe-to-spend / cash-flow aggregate (see lib/categories/system). When
   *  omitted it's derived from is_income. 'interest'/'reward' are accepted only
   *  as passthrough so editing a system category doesn't reclassify it. */
  kind?: "expense" | "income" | "transfer" | "interest" | "reward";
  /** Wealth-building reporting tag (orthogonal to kind). A non-null role forces
   *  kind='transfer' — see lib/categories/flow-role. */
  flow_role?: FlowRole | null;
};

const categorySchema = z.object({
  name: z.string().min(1).max(50),
  icon: z.string().max(10),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  is_income: z.boolean().optional(),
  kind: z.enum(["expense", "income", "transfer", "interest", "reward"]).optional(),
  flow_role: z.enum(FLOW_ROLES).nullable().optional(),
});

/**
 * Resolve the canonical `kind` + `is_income` + `flow_role` for a category write
 * from the (looser) form input, enforcing the flow-role→transfer contract that
 * the REST API at /api/categories already applies. A wealth-building flow_role
 * is an internal move, so it forces kind='transfer' regardless of what else was
 * sent — otherwise savings-rate double-counts it as spending (migration 0060).
 */
function resolveCategoryKind(input: CategoryInput): {
  kind: NonNullable<CategoryInput["kind"]>;
  isIncome: 0 | 1;
  flowRole: FlowRole | null;
} {
  const flowRole = input.flow_role ?? null;
  const kind =
    transferKindForFlowRole(flowRole) ??
    input.kind ??
    (input.is_income ? "income" : "expense");
  return { kind, isIncome: kind === "income" ? 1 : 0, flowRole };
}

export async function createCategory(input: CategoryInput) {
  if (!categorySchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  const max = await core
    .prepare("SELECT MAX(sort_order) AS s FROM categories WHERE user_id = ?")
    .bind(user.id)
    .first<{ s: number | null }>();
  const nextSort = (max?.s ?? 0) + 1;
  const { kind, isIncome, flowRole } = resolveCategoryKind(input);

  try {
    await core
      .prepare(
        `INSERT INTO categories
           (id, user_id, household_id, name, icon, color, is_income, kind, flow_role, is_archived, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        householdId,
        input.name,
        input.icon,
        input.color,
        isIncome,
        kind,
        flowRole,
        nextSort,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

export async function updateCategory(id: string, input: CategoryInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!categorySchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const { kind, isIncome, flowRole } = resolveCategoryKind(input);

  try {
    await core
      .prepare(
        `UPDATE categories SET name = ?, icon = ?, color = ?, is_income = ?, kind = ?, flow_role = ?
         WHERE id = ?
           AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
      )
      .bind(input.name, input.icon, input.color, isIncome, kind, flowRole, id, user.id, householdId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

export async function archiveCategory(id: string, archive: boolean) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  try {
    await core
      .prepare(
        `UPDATE categories SET is_archived = ?
         WHERE id = ?
           AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
      )
      .bind(archive ? 1 : 0, id, user.id, householdId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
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

// ── Coaching Notes (admin only) ───────────────────────────────────────────────

export async function updateCoachingNotes(clientId: string, notes: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid id" };
  if (!z.string().max(10000).safeParse(notes).success) return { error: "Notes too long" };

  const user = await requireRequestUser();
  const { core } = await getDbs();

  const profile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") return { error: "Unauthorized" };

  const stored = notes ? encryptNote(notes) : null;

  try {
    await core
      .prepare("UPDATE profiles SET coaching_notes = ? WHERE id = ?")
      .bind(stored, clientId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath(`/admin/clients/${clientId}`);
  return {};
}

// ── Summary Email ─────────────────────────────────────────────────────────────

export async function sendSummaryEmail(clientId: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid id" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const adminProfile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (adminProfile?.role !== "admin") return { error: "Unauthorized" };

  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return { error: "Email service not configured (RESEND_API_KEY missing)" };

  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0]!;
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const adminClient = createAdminClient();
  const [clientProfile, accountsRes, spendTxnsRes, incomeTxnsRes, budgetsRes, goalsRes, clientUser] =
    await Promise.all([
      core.prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1").bind(clientId).first<{ full_name: string | null }>(),
      core.prepare(
        // Disconnected banks excluded so the coach overview totals match
        // what the client sees on their dashboard.
        `SELECT type, current_balance_cents FROM accounts
         WHERE user_id = ?
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE user_id = ? AND status = 'disconnected'
                ))`,
      ).bind(clientId, clientId)
        .all<{ type: string; current_balance_cents: number }>(),
      ledger
        .prepare(
          `SELECT id, amount_cents, category_id FROM transactions
           WHERE user_id = ? AND date >= ? AND date <= ? AND amount_cents > 0`,
        )
        .bind(clientId, monthStart, monthEnd)
        .all<{ id: string; amount_cents: number; category_id: string | null }>(),
      ledger
        .prepare(
          `SELECT amount_cents FROM transactions
           WHERE user_id = ? AND date >= ? AND date <= ? AND amount_cents < 0`,
        )
        .bind(clientId, monthStart, monthEnd)
        .all<{ amount_cents: number }>(),
      core.prepare("SELECT amount_cents FROM budgets WHERE user_id = ? AND month = ?")
        .bind(clientId, monthStart)
        .all<{ amount_cents: number }>(),
      core.prepare(
        `SELECT g.name, g.target_amount_cents, g.current_amount_cents,
                g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE g.user_id = ? AND g.status = 'active' LIMIT 3`,
      ).bind(clientId).all<{ name: string; target_amount_cents: number; current_amount_cents: number; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>(),
      adminClient.auth.admin.getUserById(clientId).catch(() => ({ data: null })),
    ]);

  const accounts = accountsRes.results ?? [];
  const spendTxns = spendTxnsRes.results ?? [];
  const incomeTxns = incomeTxnsRes.results ?? [];
  const budgets = budgetsRes.results ?? [];
  const goals = goalsRes.results ?? [];

  // Hydrate category names from compound-core in one query.
  const catIds = Array.from(new Set(spendTxns.map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMap = new Map<string, string>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const catRes = await core
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string }>();
    for (const c of catRes.results ?? []) catMap.set(c.id, c.name);
  }

  const clientEmail = (clientUser as { user?: { email?: string } } | null)?.user?.email;
  if (!clientEmail) return { error: "Could not find client email" };

  const fmt = (c: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);

  const totalAssets = accounts.filter((a) => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = accounts.filter((a) => a.type === "credit" || a.type === "loan").reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth    = totalAssets - totalDebt;
  const totalSpent  = spendTxns.reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = incomeTxns.reduce((s, t) => s + Math.abs(t.amount_cents), 0);
  const totalBudgeted = budgets.reduce((s, b) => s + b.amount_cents, 0);

  const catSpend: Record<string, { name: string; total: number }> = {};
  for (const t of spendTxns) {
    if (!t.category_id) continue;
    const name = catMap.get(t.category_id);
    if (!name) continue;
    catSpend[t.category_id] = { name, total: (catSpend[t.category_id]?.total ?? 0) + t.amount_cents };
  }
  const topCats = Object.values(catSpend).sort((a, b) => b.total - a.total).slice(0, 3);

  const firstName = clientProfile?.full_name?.split(" ")[0] ?? "there";
  const budgetStatus = totalBudgeted > 0
    ? totalSpent <= totalBudgeted
      ? `✅ On track — ${fmt(totalBudgeted - totalSpent)} remaining of your ${fmt(totalBudgeted)} budget.`
      : `⚠️ Over budget by ${fmt(totalSpent - totalBudgeted)} this month.`
    : "No budget set for this month.";

  const html = `<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #1a1a18;">
  <div style="background: #085041; border-radius: 16px; padding: 28px; margin-bottom: 24px; color: white;">
    <p style="margin: 0 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: rgba(255,255,255,0.6);">Make It Compound · ${monthLabel}</p>
    <p style="margin: 0 0 8px; font-size: 14px; color: rgba(255,255,255,0.8);">Hi ${firstName},</p>
    <h1 style="margin: 0; font-size: 28px; font-weight: 700;">Net Worth: ${fmt(netWorth)}</h1>
    <div style="display: flex; gap: 24px; margin-top: 16px; font-size: 13px;">
      <span style="color: rgba(255,255,255,0.7);">Assets: <strong style="color:white">${fmt(totalAssets)}</strong></span>
      <span style="color: rgba(255,255,255,0.7);">Debt: <strong style="color:white">${fmt(totalDebt)}</strong></span>
    </div>
  </div>

  <div style="background: #f9f8f4; border-radius: 12px; padding: 20px; margin-bottom: 16px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7280;">Budget · ${monthLabel}</p>
    <p style="margin: 0 0 8px; font-size: 14px;">${budgetStatus}</p>
    <p style="margin: 0; font-size: 13px; color: #6b7280;">Income received: <strong style="color: #085041">${fmt(totalIncome)}</strong> · Spent: <strong>${fmt(totalSpent)}</strong></p>
  </div>

  ${topCats.length > 0 ? `
  <div style="background: #f9f8f4; border-radius: 12px; padding: 20px; margin-bottom: 16px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7280;">Top spending</p>
    ${topCats.map(c => `<p style="margin: 0 0 6px; font-size: 14px; display: flex; justify-content: space-between;"><span>${c.name}</span><strong>${fmt(c.total)}</strong></p>`).join("")}
  </div>` : ""}

  ${goals.length > 0 ? `
  <div style="background: #f9f8f4; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7280;">Goals</p>
    ${goals.map(g => {
      const currentCents = resolveGoalCurrentCents({
        accountId:            g.account_id,
        startingBalanceCents: g.starting_balance_cents,
        accountBalanceCents:  g.account_balance_cents,
        currentAmountCents:   g.current_amount_cents,
      });
      const pct = g.target_amount_cents > 0 ? Math.min(Math.round((currentCents / g.target_amount_cents) * 100), 100) : 0;
      return `<p style="margin: 0 0 6px; font-size: 14px;">${g.name}: <strong>${fmt(currentCents)}</strong> / ${fmt(g.target_amount_cents)} <span style="color: #6b7280">(${pct}%)</span></p>`;
    }).join("")}
  </div>` : ""}

  <div style="text-align: center; margin-top: 24px;">
    <a href="${process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com"}/app" style="background: #085041; color: white; text-decoration: none; padding: 12px 28px; border-radius: 12px; font-weight: 600; font-size: 14px; display: inline-block;">View your portal →</a>
  </div>
  <p style="text-align: center; font-size: 11px; color: #9ca3af; margin-top: 20px;">Make It Compound · Financial Coaching</p>
</body>
</html>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Make It Compound <noreply@makeitcompound.com>",
      to: [clientEmail],
      subject: `Your ${monthLabel} financial summary`,
      html,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    return { error: `Email send failed: ${err}` };
  }

  const { audit } = await getDbs();
  await audit
    .prepare(
      `INSERT INTO audit_log (id, user_id, action, target_user_id, metadata)
       VALUES (?, ?, 'admin_send_summary_email', ?, ?)`,
    )
    .bind(crypto.randomUUID(), user.id, clientId, JSON.stringify({ month: monthLabel }))
    .run();

  return {};
}

// ── Category Rules ────────────────────────────────────────────────────────────

export type RuleInput = {
  pattern: string;
  match_type: string;
  category_id: string;
  /** Optional exact-amount binding (cents). null/undefined = matches any amount.
   *  Required for payment-network merchants (Venmo, Zelle, …) — a wildcard
   *  rule there never fires. See lib/categories/match-rule.ts. */
  amount_cents?: number | null;
};

const ruleSchema = z.object({
  pattern: z.string().min(1).max(200),
  match_type: z.enum(["contains", "startsWith", "exact"]),
  category_id: z.string().uuid(),
  amount_cents: z.number().int().positive().max(1_000_000_00).nullable().optional(),
});

export async function createCategoryRule(input: RuleInput) {
  if (!ruleSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  const normalized = normalizeMerchant(input.pattern);
  if (!isUsableRuleKey(normalized)) {
    return { error: "Pattern is too short or too long after normalization." };
  }

  // Payment-network merchants (Venmo, Zelle, Cash App, PayPal, Apple Cash)
  // carry many kinds of charges under one name, so the matcher skips
  // any-amount rules for them (match-rule Pass 4). A wildcard rule here would
  // be silently dead — reject it up front with an actionable message.
  const amountCents = input.amount_cents ?? null;
  if (isPaymentNetwork(normalized) && amountCents == null) {
    return { error: "Venmo, Zelle, and similar payment apps need an exact amount — an any-amount rule never matches." };
  }

  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    // ON CONFLICT target MUST list all three columns of the unique index
    // idx_category_rules_scope_pattern_amount (migration 0019):
    // (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1)).
    // A two-column target raises "ON CONFLICT clause does not match any
    // PRIMARY KEY or UNIQUE constraint" — which previously made this entire
    // server action throw on every call.
    await core
      .prepare(
        `INSERT INTO category_rules
           (id, user_id, household_id, pattern, pattern_normalized, match_type, category_id, amount_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1)) DO UPDATE SET
           pattern     = excluded.pattern,
           match_type  = excluded.match_type,
           category_id = excluded.category_id`,
      )
      .bind(
        crypto.randomUUID(), user.id, householdId,
        input.pattern, normalized, input.match_type, input.category_id, amountCents,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/rules");
  return {};
}

export async function deleteCategoryRule(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  try {
    // Members can delete rules belonging to their household OR rules
    // they themselves wrote pre-household. The composite scope mirrors
    // sharedResourceWhere().
    const { householdId } = await getHouseholdKey(user.id, env);

    // Capture the pattern before deleting so we can tombstone it if it's a
    // seeded default — otherwise seedDefaultCategoryRules re-inserts it on the
    // user's next login (it runs every login). Scope mirrors the DELETE below.
    let deletedPattern: string | null = null;
    if (householdId) {
      const row = await core
        .prepare(
          `SELECT pattern FROM category_rules
           WHERE id = ? AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
        )
        .bind(id, householdId, user.id)
        .first<{ pattern: string }>();
      deletedPattern = row?.pattern ?? null;
      await core
        .prepare(
          `DELETE FROM category_rules
           WHERE id = ? AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
        )
        .bind(id, householdId, user.id)
        .run();
    } else {
      const row = await core
        .prepare("SELECT pattern FROM category_rules WHERE id = ? AND user_id = ? AND household_id IS NULL")
        .bind(id, user.id)
        .first<{ pattern: string }>();
      deletedPattern = row?.pattern ?? null;
      await core
        .prepare("DELETE FROM category_rules WHERE id = ? AND user_id = ? AND household_id IS NULL")
        .bind(id, user.id)
        .run();
    }

    // Tombstone deleted defaults so they don't re-seed (migration 0075).
    if (deletedPattern) {
      const { DEFAULT_RULE_PATTERNS } = await import("@/lib/onboarding/default-category-rules");
      if (DEFAULT_RULE_PATTERNS.has(deletedPattern)) {
        await core
          .prepare(
            "INSERT OR IGNORE INTO dismissed_default_rules (user_id, pattern) VALUES (?, ?)",
          )
          .bind(user.id, deletedPattern)
          .run();
      }
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/rules");
  return {};
}

export async function applyCategorizationRules() {
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  // Uses the SAME shared matchRule logic that Plaid sync uses (entity-keyed
  // passes first, then pattern-keyed). The previous implementation was a
  // divergent fork that ignored pattern_normalized, ignored amount_cents,
  // and used `'startsWith'` as the match-type literal — none of which
  // matched what sync writes. That meant a user clicking "Apply rules"
  // got fundamentally different results from a sync, and a stale legacy
  // `(VENMO → Daycare)` rule could blanket every Venmo charge here even
  // though sync correctly skipped it. Single source of truth now.
  // Read-only call — use the raw binding (not the session) so external
  // helpers that expect D1Database receive the correct type.
  const rules = await loadRulesForScope(env.DB_CORE, user.id, householdId);

  const uncatRes = await ledger
    .prepare(
      `SELECT id, name, merchant_name, amount_cents,
              merchant_entity_id, counterparty_entity_id
       FROM transactions
       WHERE ${sc.whereClause} AND category_id IS NULL`,
    )
    .bind(...sc.binds)
    .all<{
      id: string; name: string; merchant_name: string | null; amount_cents: number;
      merchant_entity_id: string | null; counterparty_entity_id: string | null;
    }>();

  const uncategorized = uncatRes.results ?? [];

  if (!rules.length || !uncategorized.length) return { applied: 0 };

  const updates: { id: string; category_id: string }[] = [];
  for (const txn of uncategorized) {
    const hit = matchRule(
      {
        rawMerchant:          txn.merchant_name ?? txn.name ?? "",
        amountCents:          txn.amount_cents,
        entityId:             txn.merchant_entity_id,
        counterpartyEntityId: txn.counterparty_entity_id,
      },
      rules,
    );
    if (hit) updates.push({ id: txn.id, category_id: hit.categoryId });
  }

  // Batch updates: one UPDATE per distinct category, scoped to the
  // household so a member's "apply rules" run can update shared rows.
  const byCat = new Map<string, string[]>();
  for (const u of updates) {
    const ids = byCat.get(u.category_id) ?? [];
    ids.push(u.id);
    byCat.set(u.category_id, ids);
  }
  try {
    for (const [category_id, ids] of byCat) {
      const ph = ids.map(() => "?").join(",");
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?, ai_confidence = 'high', category_source = 'user'
           WHERE id IN (${ph}) AND ${sc.whereClause}`,
        )
        .bind(category_id, ...ids, ...sc.binds)
        .run();
    }
  } catch (err) {
    return { error: toUserMessage(err), applied: 0 };
  }

  if (updates.length > 0) {
    await invalidateRecurringCaches(user.id, env);
    await flushBookmark(ledger);
    revalidatePath("/app/transactions");
    revalidatePath("/app/budget");
    revalidatePath("/app");
  }
  return { applied: updates.length };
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
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const existing = await core
      .prepare(`SELECT id FROM category_targets WHERE ${scope.sql} AND category_id = ? LIMIT 1`)
      .bind(...scope.binds, parsed.data.category_id)
      .first<{ id: string }>();

    if (existing) {
      await core
        .prepare(
          `UPDATE category_targets
             SET target_cents = ?, target_date = ?, note = ?,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ?`,
        )
        .bind(parsed.data.target_cents, parsed.data.target_date ?? null, parsed.data.note ?? null, existing.id)
        .run();
    } else {
      await core
        .prepare(
          `INSERT INTO category_targets (id, user_id, household_id, category_id, target_cents, target_date, note)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(), user.id, householdId, parsed.data.category_id,
          parsed.data.target_cents, parsed.data.target_date ?? null, parsed.data.note ?? null,
        )
        .run();
    }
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
  const scope = sharedResourceWhere(householdId, user.id);
  try {
    await core
      .prepare(`DELETE FROM category_targets WHERE ${scope.sql} AND category_id = ?`)
      .bind(...scope.binds, categoryId)
      .run();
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
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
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

  await flushBookmark(core, ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  return {};
}

export async function unsplitTransaction(transactionId: string) {
  if (!uuidSchema.safeParse(transactionId).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core } = await getDbs();

  try {
    await core
      .prepare("DELETE FROM transaction_splits WHERE transaction_id = ? AND user_id = ?")
      .bind(transactionId, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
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

  await flushBookmark(ledger);
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { imported: rows.length };
}

// ── Admin: client management ──────────────────────────────────────────────────

async function requireAdmin() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  const profile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  // Defense-in-depth: role='admin' alone is not enough — the email must
  // also match the single configured ADMIN_EMAIL. Mirrors the page-level
  // gating in /admin/* layouts so the API surface can't be reached by any
  // future or accidental "admin" role assignment.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const userEmail  = user.email?.toLowerCase();
  if (profile?.role !== "admin" || !adminEmail || userEmail !== adminEmail) {
    throw new Error("Forbidden");
  }
  return { user };
}

const adminClientSchema = z.object({
  full_name: z.string().max(100).optional(),
  status: z.enum(["active", "invited", "paused"]).optional(),
  household_size: z.coerce.number().int().min(1).max(20).nullable().optional(),
  monthly_income_cents: z.coerce.number().int().min(0).max(100_000_00).nullable().optional(),
});

export async function adminUpdateClient(
  clientId: string,
  input: {
    full_name?: string;
    status?: "active" | "invited" | "paused";
    household_size?: number | null;
    monthly_income_cents?: number | null;
  }
) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid client id" };
  const parsed = adminClientSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const { user: adminUser } = await requireAdmin();
  const { core, env } = await getDbs();

  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.full_name !== undefined) { sets.push("full_name = ?"); params.push(input.full_name || null); }
  if (input.status !== undefined)    { sets.push("status = ?");    params.push(input.status); }
  if (input.household_size !== undefined) { sets.push("household_size = ?"); params.push(input.household_size); }
  if (input.monthly_income_cents !== undefined) { sets.push("monthly_income_cents = ?"); params.push(input.monthly_income_cents); }
  if (sets.length === 0) return {};
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  try {
    await core
      .prepare(`UPDATE profiles SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, clientId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // full_name is a cached profile column — bust the edited client's cache.
  await invalidateProfileCache(env.KV_CACHE, clientId);

  void auditAction({ userId: adminUser.id, action: "admin.update_client", resourceType: "user", resourceId: clientId, success: true });
  await flushBookmark(core);
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin");
  return {};
}

export async function adminDeleteClient(clientId: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid client id" };

  const { user: adminUser } = await requireAdmin();
  const admin = createAdminClient();

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { stage: "initiated" } });

  await admin.auth.admin.signOut(clientId, "others");

  const { error } = await admin.auth.admin.deleteUser(clientId);
  if (error) {
    void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { error: "deleteUser failed" } });
    return { error: toUserMessage(error) };
  }

  // Cascade deletes happen at the Supabase Auth level. D1 rows for this user
  // are removed by the FK cascade-on-delete declared in schema/core.sql when
  // we delete from profiles. Do that explicitly here so the D1 state matches.
  try {
    const { core } = await getDbs();
    await core.prepare("DELETE FROM profiles WHERE id = ?").bind(clientId).run();
  } catch {
    /* non-fatal — admin can hand-clean */
  }

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: true });
  revalidatePath("/admin");
  return {};
}

// ── Recurring overrides ──────────────────────────────────────────────────────

const overrideKindSchema = z.enum(["exclude", "force_include"]);
const merchantKeySchema  = z.string().min(1).max(200);

/**
 * Mark a merchant as either "not a subscription" (exclude) or "definitely
 * a subscription" (force_include). Household-shared per migration 0011.
 *
 * Invalidates the bills-recurring KV cache afterward so the page picks
 * up the change immediately instead of waiting for the 4h TTL.
 */
export async function setRecurringOverride(merchantKey: string, kind: "exclude" | "force_include") {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (!overrideKindSchema.safeParse(kind).success) return { error: "Invalid kind" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await setOverrideDb(user.id, merchantKey, kind, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, kind },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

/**
 * Set/clear the billing-frequency override for a merchant. Cadence is
 * either months-based ({ months: N }) or days-based ({ days: N }); null
 * clears the override. The two units are mutually exclusive — the lib
 * persists whichever the caller passes and nulls the other column.
 *
 * Used on /app/subscriptions to mark non-monthly subs (quarterly /
 * annual / weekly daycare Venmo / biweekly paycheck) so the per-month
 * equivalent renders correctly.
 */
export async function setRecurringFrequency(
  merchantKey: string,
  frequency:   { months: number } | { days: number } | null,
) {
  log.info("recurring_freq.received", { merchantKey, frequency });
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (frequency && "months" in frequency) {
    if (!Number.isInteger(frequency.months) || frequency.months < 1 || frequency.months > 36) {
      return { error: "Frequency must be 1-36 months" };
    }
  } else if (frequency && "days" in frequency) {
    if (!Number.isInteger(frequency.days) || frequency.days < 1 || frequency.days > 365) {
      return { error: "Frequency must be 1-365 days" };
    }
  }
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await setFrequencyDb(user.id, merchantKey, frequency, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, frequency },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

/**
 * Pin or clear the user's expected charge amount for a recurring merchant.
 * Pass `null` to clear. Cents-based to avoid float drift; the UI converts
 * dollars in. tolerancePct is optional and defaults at the lib layer.
 *
 * Setting an expected amount implicitly marks the merchant as a real
 * subscription (kind='force_include') — the same auto-promote behavior
 * as setRecurringFrequency.
 */
export async function setRecurringExpectedAmount(
  merchantKey: string,
  value:       { expectedCents: number; tolerancePct?: number } | null,
) {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (value) {
    if (!Number.isInteger(value.expectedCents) || value.expectedCents < 1 || value.expectedCents > 1_000_000) {
      return { error: "Expected amount must be between $0.01 and $10,000" };
    }
    if (typeof value.tolerancePct === "number") {
      if (!Number.isInteger(value.tolerancePct) || value.tolerancePct < 1 || value.tolerancePct > 100) {
        return { error: "Tolerance must be 1-100%" };
      }
    }
  }
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await setExpectedAmountDb(user.id, merchantKey, value, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, expectedAmount: value },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app/bills");
  revalidatePath("/app");
  return {};
}

export async function clearRecurringOverride(merchantKey: string) {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await clearOverrideDb(user.id, merchantKey, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_cleared",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

/**
 * Snooze the "Possibly cancelled" badge for one detection cycle.
 *
 * The snooze duration is derived from the subscription's frequency so the
 * badge comes back automatically at the right time:
 *   monthly  → ~52 days   (30 × 1.5 + 7)
 *   quarterly → ~142 days
 *   annual   → ~554 days (~18 months)
 *
 * If the sub still hasn't charged by then, it's flagged again — no
 * permanent suppression, no cleanup job needed.
 */
export async function snoozeStaleSubscription(
  merchantKey:     string,
  frequencyMonths: number,
  frequencyDays:   number | null,
) {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (!Number.isInteger(frequencyMonths) || frequencyMonths < 1 || frequencyMonths > 36) {
    return { error: "Frequency must be 1-36 months" };
  }
  if (frequencyDays !== null && (!Number.isInteger(frequencyDays) || frequencyDays < 1 || frequencyDays > 365)) {
    return { error: "Frequency must be 1-365 days" };
  }
  const user = await requireRequestUser();
  const { env }  = await getDbs();
  await setStaleSnoozedDb(user.id, merchantKey, frequencyMonths, frequencyDays, env);
  await invalidateRecurringCaches(user.id, env);
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, snooze: true },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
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

async function invalidateRecurringCache(userId: string, env: Awaited<ReturnType<typeof getEnvAsync>>) {
  const d = new Date();
  const mk = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const { householdId } = await getHouseholdKey(userId, env);
  const scopePart = householdId ? `hh:${householdId}` : userId;
  await Promise.all([
    env.KV_CACHE.delete(`recurring:${scopePart}:${mk}`),
    env.KV_CACHE.delete(`bills:${scopePart}:${mk}`),
    env.KV_CACHE.delete(`income:${scopePart}:${mk}`),
    // Also clear any pre-scope legacy keys for this user, so the rollout
    // doesn't leave a stale slot behind.
    env.KV_CACHE.delete(`recurring:${userId}:${mk}`),
    env.KV_CACHE.delete(`bills:${userId}:${mk}`),
    env.KV_CACHE.delete(`income:${userId}:${mk}`),
  ]);
}

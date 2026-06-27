/**
 * Budget-method changes — archive, history, restore (Sprint 5).
 *
 * Method changes ARCHIVE, never delete: the active budget_setup row gets
 * archived_at + archived_reason stamped and a fresh row (completed_at NULL)
 * is created for the new method. The method's raw-data tables (fixed_bills,
 * sinking_funds, zero_based_categories, fifty_thirty_twenty_categories,
 * custom_method_client_setup, envelope_buckets, envelope_ledger, mappings)
 * are keyed to user_id and are NOT touched — which is what makes restore a
 * pure un-archive of the setup row (envelope carries come back intact).
 *
 * budget_method_history is APPEND-ONLY: one row per change (and per restore,
 * with from_method NULL), the complete record for support + analytics + the
 * restore offer. Never update or delete its rows.
 *
 * Shared by the consumer route (POST /api/budget-method/change — changed_by
 * 'user', reason 'method_change') and the coach forceReset path
 * (POST /api/coach/clients/[clientId]/budget-method — changed_by 'coach',
 * reason 'coach_reset'). Only 'method_change' archives are client-restorable;
 * restoring a 'coach_reset' would bypass the coach's decision.
 *
 * Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { BudgetMethod } from "@/lib/budget-methods/types";

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export type ArchiveReason = "method_change" | "coach_reset" | "user_request" | "abandoned";
export type MethodChangedBy = "user" | "coach";

export interface MethodChangeResult {
  /** The setup row archived by this change — null when the user had none. */
  archivedSetupId: string | null;
  newSetupId: string;
  /** True when a completed, client-restorable setup exists for the NEW
   *  method (drives the restore-offer interstitial before onboarding). */
  hasPriorSetupForNewMethod: boolean;
  fromMethod: BudgetMethod | null;
}

interface ActiveSetupLite {
  id: string;
  budget_method: BudgetMethod;
  completed_at: string | null;
}

// NOTE: always filter archived_at IS NULL — archived rows are historical
// setups from method changes and must not appear in active views.
// Deliberately does NOT filter cancelled_at: this helper manages the
// one-active-row SLOT (partial unique index WHERE archived_at IS NULL), which
// a cancelled setup still occupies. User-visible "active setup" reads
// (dbGetBudgetSetup and friends) additionally require cancelled_at IS NULL;
// method changes can't be reached by a cancelled (gated-out) user anyway.
async function getActiveSetupLite(db: D1Queryable, userId: string): Promise<ActiveSetupLite | null> {
  return db
    .prepare(
      `SELECT id, budget_method, completed_at FROM budget_setup
       WHERE user_id = ? AND archived_at IS NULL LIMIT 1`,
    )
    .bind(userId)
    .first<ActiveSetupLite>();
}

function insertHistoryStmt(
  db: D1Queryable,
  input: {
    userId: string;
    fromMethod: BudgetMethod | null;
    toMethod: BudgetMethod;
    changedBy: MethodChangedBy;
    budgetSetupId: string | null;
  },
) {
  return db
    .prepare(
      `INSERT INTO budget_method_history (id, user_id, from_method, to_method, changed_by, budget_setup_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), input.userId, input.fromMethod, input.toMethod, input.changedBy, input.budgetSetupId);
}

/**
 * Archive the current active setup (when one exists), record history, and
 * create the new method's fresh setup row — atomically in one D1 batch.
 *
 * A brand-new user with no setup row just gets the new row (no archive, but
 * still a history row with from_method NULL). An incomplete setup is archived
 * like any other — it simply never qualifies for the restore offer
 * (restorable = completed setups only).
 *
 * Pass `coachCustomerId` when the user is a coached client so that the
 * coach-facing "method changed — review recommended" flag is stamped atomically
 * in the same batch. Omit (or pass null) for direct customers.
 */
export async function changeBudgetMethod(
  db: D1Queryable,
  userId: string,
  newMethod: BudgetMethod,
  changedBy: MethodChangedBy,
  reason: Extract<ArchiveReason, "method_change" | "coach_reset"> = "method_change",
  coachCustomerId: string | null = null,
): Promise<MethodChangeResult> {
  const active = await getActiveSetupLite(db, userId);
  const newSetupId = crypto.randomUUID();

  const stmts = [];
  if (active) {
    stmts.push(
      db
        .prepare(
          `UPDATE budget_setup
           SET archived_at = ${NOW_SQL}, archived_reason = ?, updated_at = ${NOW_SQL}
           WHERE id = ? AND user_id = ?`,
        )
        .bind(reason, active.id, userId),
    );
  }
  stmts.push(
    insertHistoryStmt(db, {
      userId,
      fromMethod: active?.budget_method ?? null,
      toMethod: newMethod,
      changedBy,
      budgetSetupId: active?.id ?? null,
    }),
  );
  stmts.push(
    db
      .prepare(
        `INSERT INTO budget_setup (id, user_id, budget_method, method_data, completed_at)
         VALUES (?, ?, ?, '{}', NULL)`,
      )
      .bind(newSetupId, userId, newMethod),
  );
  if (coachCustomerId !== null) {
    stmts.push(flagMethodChangeForCoachStmt(db, coachCustomerId));
  }
  await db.batch(stmts);

  const prior = await findRestorableSetup(db, userId, newMethod);
  return {
    archivedSetupId: active?.id ?? null,
    newSetupId,
    hasPriorSetupForNewMethod: !!prior,
    fromMethod: active?.budget_method ?? null,
  };
}

/** Archived setups older than this are NOT restorable (Gap 7) — a year-old
 *  budget no longer reflects the user's life, so offering it back wholesale
 *  does more harm than re-onboarding. The offer simply doesn't appear
 *  (findRestorableSetup filters), and a direct restore POST gets 403
 *  `setup_expired`. */
export const RESTORE_MAX_AGE_DAYS = 365;

function isRestoreExpired(archivedAt: string, now = Date.now()): boolean {
  const archivedMs = Date.parse(archivedAt);
  if (!Number.isFinite(archivedMs)) return true; // treat unparseable timestamp as expired
  return now - archivedMs > RESTORE_MAX_AGE_DAYS * 86_400_000;
}

export interface RestorableSetup {
  id: string;
  budgetMethod: BudgetMethod;
  monthlyIncomeCents: number | null;
  /** Raw method_data JSON — callers parse with the method's tolerant parser. */
  methodDataRaw: string | null;
  completedAt: string;
  archivedAt: string;
}

/**
 * Most recently archived, client-restorable setup for a method: archived by a
 * client-initiated change ('method_change' — coach resets are intentional and
 * never client-restorable) and COMPLETED (an abandoned mid-onboarding setup
 * isn't worth restoring; the user just restarts clean). Setups archived more
 * than RESTORE_MAX_AGE_DAYS ago are excluded — the restore-offer interstitial
 * never appears for them ("start fresh" is the only path).
 */
export async function findRestorableSetup(
  db: D1Queryable,
  userId: string,
  method: BudgetMethod,
): Promise<RestorableSetup | null> {
  const row = await db
    .prepare(
      `SELECT id, budget_method, monthly_income_cents, method_data, completed_at, archived_at
       FROM budget_setup
       WHERE user_id = ? AND budget_method = ?
         AND archived_at IS NOT NULL AND archived_reason = 'method_change'
         AND completed_at IS NOT NULL
       ORDER BY archived_at DESC LIMIT 1`,
    )
    .bind(userId, method)
    .first<{
      id: string;
      budget_method: BudgetMethod;
      monthly_income_cents: number | null;
      method_data: string | null;
      completed_at: string;
      archived_at: string;
    }>();
  if (!row || isRestoreExpired(row.archived_at)) return null;
  return {
    id: row.id,
    budgetMethod: row.budget_method,
    monthlyIncomeCents: row.monthly_income_cents,
    methodDataRaw: row.method_data,
    completedAt: row.completed_at,
    archivedAt: row.archived_at,
  };
}

export type RestoreError =
  | "not_found"          // no such archived row for this user
  | "not_restorable"     // archived for a reason other than 'method_change' (e.g. coach_reset)
  | "expired"            // archived more than RESTORE_MAX_AGE_DAYS ago (Gap 7)
  | "method_mismatch"    // archived row's method ≠ the active (incomplete) setup's method
  | "already_complete";  // active setup is complete — nothing to restore over

export interface RestoreResult {
  ok: true;
  budgetMethod: BudgetMethod;
  /** Transactions dated in [gapStart, gapEnd] were mapped (if at all) under
   *  the abandoned method — flagged for review, never auto-remapped. */
  gapStart: string;
  gapEnd: string;
}

/** Gap-review marker stamped into the restored row's method_data; the
 *  dashboard shows a dismissible "transactions from this period need review"
 *  hint while present. Unknown to the per-method zod parsers, which strip it
 *  harmlessly from their views. */
export interface GapReview {
  gap_review_from: string;
  gap_review_to: string;
}

export function parseGapReview(raw: string | null): GapReview | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.gap_review_from === "string" && typeof obj.gap_review_to === "string") {
      return { gap_review_from: obj.gap_review_from, gap_review_to: obj.gap_review_to };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Restore = un-archive. The current (incomplete) setup is soft-deleted as
 * 'abandoned', the target row's archive stamp is cleared, and everything that
 * was keyed to user_id (bills, funds, categories, snapshots, mappings) is
 * live again because it was never deleted. Gap-period transactions — dated
 * between the archive and the restore — stay mapped to the abandoned method's
 * tables (no retroactive remap); the dashboard flags them for review via the
 * gap_review marker.
 */
export async function restoreArchivedSetup(
  db: D1Queryable,
  userId: string,
  archivedSetupId: string,
): Promise<RestoreResult | { ok: false; error: RestoreError }> {
  const target = await db
    .prepare(
      `SELECT id, budget_method, method_data, archived_at, archived_reason, completed_at
       FROM budget_setup WHERE id = ? AND user_id = ? AND archived_at IS NOT NULL LIMIT 1`,
    )
    .bind(archivedSetupId, userId)
    .first<{
      id: string;
      budget_method: BudgetMethod;
      method_data: string | null;
      archived_at: string;
      archived_reason: string | null;
      completed_at: string | null;
    }>();
  if (!target) return { ok: false, error: "not_found" };
  if (target.archived_reason !== "method_change" || !target.completed_at) {
    return { ok: false, error: "not_restorable" };
  }
  if (isRestoreExpired(target.archived_at)) {
    return { ok: false, error: "expired" };
  }

  const active = await getActiveSetupLite(db, userId);
  if (active?.completed_at) return { ok: false, error: "already_complete" };
  if (!active || active.budget_method !== target.budget_method) {
    return { ok: false, error: "method_mismatch" };
  }

  const gapStart = target.archived_at.slice(0, 10);
  const gapEnd = new Date().toISOString().slice(0, 10);

  // Stamp the gap-review marker into the restored row's stored JSON without
  // disturbing the method's own fields.
  let methodData: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(target.method_data ?? "{}");
    methodData = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    methodData = {};
  }
  methodData.gap_review_from = gapStart;
  methodData.gap_review_to = gapEnd;

  await db.batch([
    db
      .prepare(
        `UPDATE budget_setup
         SET archived_at = ${NOW_SQL}, archived_reason = 'abandoned', updated_at = ${NOW_SQL}
         WHERE id = ? AND user_id = ?`,
      )
      .bind(active.id, userId),
    db
      .prepare(
        `UPDATE budget_setup
         SET archived_at = NULL, archived_reason = NULL, method_data = ?, updated_at = ${NOW_SQL}
         WHERE id = ? AND user_id = ?`,
      )
      .bind(JSON.stringify(methodData), target.id, userId),
    // from_method NULL marks a restore, not a real change; budget_setup_id
    // points at the row this restore archived (the abandoned attempt).
    insertHistoryStmt(db, {
      userId,
      fromMethod: null,
      toMethod: target.budget_method,
      changedBy: "user",
      budgetSetupId: active.id,
    }),
  ]);

  return { ok: true, budgetMethod: target.budget_method, gapStart, gapEnd };
}

/** Stamp the coach-facing "method changed — review recommended" flag on the
 *  client's active connection (no-op for direct customers). */
export function flagMethodChangeForCoachStmt(db: D1Queryable, customerId: string) {
  return db
    .prepare(
      `UPDATE coach_connections
       SET method_changed_at = ${NOW_SQL}, method_changed_reviewed = 0,
           updated_at = ${NOW_SQL}
       WHERE customer_id = ? AND status = 'active'`,
    )
    .bind(customerId);
}

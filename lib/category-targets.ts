/**
 * Category targets / sinking funds (migration 0059, compound-core).
 *
 * A target is a per-category savings aspiration ("$1,200 for Holiday Gifts by
 * December") that produces a *suggested monthly set-aside*. Progress reads from
 * the category's rollover carry (budgets.rollover_cents) — the existing
 * mechanism for accumulating irregular-expense funds — so no separate balance
 * ledger is needed.
 *
 * The math (`computeTargetProgress`) is pure + tested; the D1 helpers are
 * binding-first and household-scoped like the rest of the budget surface.
 */

import type { D1Database } from "@cloudflare/workers-types";

export interface CategoryTarget {
  id:          string;
  categoryId:  string;
  targetCents: number;
  targetDate:  string | null; // YYYY-MM-DD
  note:        string | null;
}

export type TargetStatus = "no_date" | "reached" | "overdue" | "on_track";

export interface TargetProgress {
  targetCents:           number;
  savedCents:            number;
  remainingCents:        number;
  pctComplete:           number;            // 0–100
  monthsLeft:            number | null;     // null when no date / date passed
  suggestedMonthlyCents: number | null;     // null when no date / already reached
  status:                TargetStatus;
}

/** Whole calendar months from `today` to `target` (can be negative). */
function monthsBetween(today: Date, target: Date): number {
  return (
    (target.getUTCFullYear() - today.getUTCFullYear()) * 12 +
    (target.getUTCMonth() - today.getUTCMonth())
  );
}

/**
 * Progress + suggested monthly set-aside for a target.
 *
 * `savedCents` is the amount already accumulated (the category's rollover
 * carry). When a deadline exists and the goal isn't met yet, the suggestion is
 * `ceil(remaining / monthsLeft)`; `monthsLeft` is at least 1 for a deadline in
 * the current or next month so we never divide by zero or suggest the full
 * balance in a panic.
 */
export function computeTargetProgress(
  targetCents: number,
  savedCents: number,
  targetDate: string | null,
  today: Date = new Date(),
): TargetProgress {
  const remaining = Math.max(0, targetCents - savedCents);
  const pct = targetCents > 0 ? Math.min(100, Math.round((savedCents / targetCents) * 100)) : 0;

  if (remaining === 0) {
    return {
      targetCents, savedCents, remainingCents: 0, pctComplete: 100,
      monthsLeft: null, suggestedMonthlyCents: null, status: "reached",
    };
  }

  if (!targetDate) {
    return {
      targetCents, savedCents, remainingCents: remaining, pctComplete: pct,
      monthsLeft: null, suggestedMonthlyCents: null, status: "no_date",
    };
  }

  const target = new Date(targetDate + "T00:00:00Z");
  const todayUTC = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (Number.isNaN(target.getTime()) || target < todayUTC) {
    return {
      targetCents, savedCents, remainingCents: remaining, pctComplete: pct,
      monthsLeft: null, suggestedMonthlyCents: null, status: "overdue",
    };
  }

  // Contribution months available before the deadline: e.g. June→December is
  // 6 (you save Jun–Nov to have it by Dec 1). Floored at 1 so a deadline this
  // month suggests setting the remainder aside now rather than dividing by 0.
  const monthsLeft = Math.max(1, monthsBetween(todayUTC, target));
  return {
    targetCents, savedCents, remainingCents: remaining, pctComplete: pct,
    monthsLeft,
    suggestedMonthlyCents: Math.ceil(remaining / monthsLeft),
    status: "on_track",
  };
}

// ── D1 helpers (household-scoped) ────────────────────────────────────────────

interface RawTargetRow {
  id: string;
  category_id: string;
  target_cents: number;
  target_date: string | null;
  note: string | null;
}

/** Load every target visible to a scope. `scopeSql`/`binds` come from
 *  sharedResourceWhere(householdId, userId) so the caller controls scoping. */
export async function loadCategoryTargets(
  core: D1Database,
  scopeSql: string,
  scopeBinds: unknown[],
): Promise<CategoryTarget[]> {
  const { results } = await core
    .prepare(
      `SELECT id, category_id, target_cents, target_date, note
       FROM category_targets WHERE ${scopeSql}`,
    )
    .bind(...scopeBinds)
    .all<RawTargetRow>();
  return (results ?? []).map((r) => ({
    id: r.id,
    categoryId: r.category_id,
    targetCents: r.target_cents,
    targetDate: r.target_date,
    note: r.note,
  }));
}

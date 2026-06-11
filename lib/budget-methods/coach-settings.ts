/**
 * coach_settings data layer (compound-core) — the coach's default budget
 * method for new clients + whether clients may pick their own.
 *
 * Behavioral contract: specs/budget-methods.md. A missing row reads as the
 * defaults (plan_ahead, coach's method wins) so coaches who never visit the
 * settings page behave exactly as before Sprint 2.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import { BUDGET_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";

export interface CoachMethodologySettings {
  defaultBudgetMethod: BudgetMethod;
  allowClientChoice: boolean;
}

export const COACH_SETTINGS_DEFAULTS: CoachMethodologySettings = {
  defaultBudgetMethod: "plan_ahead",
  allowClientChoice:   false,
};

export async function dbGetCoachSettings(
  db: D1Queryable,
  coachId: string,
): Promise<CoachMethodologySettings> {
  const row = await db
    .prepare(
      `SELECT default_budget_method, allow_client_choice
       FROM coach_settings WHERE coach_id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<{ default_budget_method: string; allow_client_choice: number }>();
  if (!row) return COACH_SETTINGS_DEFAULTS;
  const method = (BUDGET_METHODS as readonly string[]).includes(row.default_budget_method)
    ? (row.default_budget_method as BudgetMethod)
    : COACH_SETTINGS_DEFAULTS.defaultBudgetMethod;
  return { defaultBudgetMethod: method, allowClientChoice: row.allow_client_choice === 1 };
}

export async function dbUpsertCoachSettings(
  db: D1Queryable,
  coachId: string,
  settings: CoachMethodologySettings,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO coach_settings (id, coach_id, default_budget_method, allow_client_choice)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(coach_id) DO UPDATE SET
         default_budget_method = excluded.default_budget_method,
         allow_client_choice   = excluded.allow_client_choice,
         updated_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), coachId, settings.defaultBudgetMethod, settings.allowClientChoice ? 1 : 0)
    .run();
}

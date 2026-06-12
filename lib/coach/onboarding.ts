/**
 * Coach post-approval onboarding checklist (coach_onboarding_progress,
 * compound-core). One row per approved coach; created at approval time.
 *
 * Steps auto-complete as side effects of the real actions (fire-and-forget
 * via markOnboardingStep — never block the action that triggered it):
 *   - methodology_set:         coach views/saves /coach/settings/methodology
 *                              (web page render, REST GET, or POST upsert)
 *   - custom_template_created: first custom-template save
 *   - first_client_invited:    first active coach_connections row (invite
 *                              redemption or code connect)
 *   - first_session_note:      first session note created
 *
 * completed_at non-null = done or dismissed — the checklist is never shown
 * again. It never resets (a later methodology change does NOT clear step 1).
 * Coaches approved before migration 0091 have no row; the dashboard backfills
 * one with completed_at = now so they never see the checklist retroactively.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.onboarding" });

export type CoachOnboardingStep =
  | "methodology_set"
  | "custom_template_created"
  | "first_client_invited"
  | "first_session_note";

const STEP_COLUMNS: Record<CoachOnboardingStep, string> = {
  methodology_set:         "step_methodology_set",
  custom_template_created: "step_custom_template_created",
  first_client_invited:    "step_first_client_invited",
  first_session_note:      "step_first_session_note",
};

export interface CoachOnboardingProgress {
  stepMethodologySet:        boolean;
  stepCustomTemplateCreated: boolean;
  stepFirstClientInvited:    boolean;
  stepFirstSessionNote:      boolean;
  completedAt:               string | null;
}

interface ProgressRow {
  step_methodology_set: number;
  step_custom_template_created: number;
  step_first_client_invited: number;
  step_first_session_note: number;
  completed_at: string | null;
}

export async function getCoachOnboardingProgress(
  coachId: string,
): Promise<CoachOnboardingProgress | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT step_methodology_set, step_custom_template_created,
              step_first_client_invited, step_first_session_note, completed_at
       FROM coach_onboarding_progress WHERE coach_id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<ProgressRow>();
  if (!row) return null;
  return {
    stepMethodologySet:        row.step_methodology_set === 1,
    stepCustomTemplateCreated: row.step_custom_template_created === 1,
    stepFirstClientInvited:    row.step_first_client_invited === 1,
    stepFirstSessionNote:      row.step_first_session_note === 1,
    completedAt:               row.completed_at,
  };
}

/**
 * Create the progress row if it doesn't exist. `completedAt` set = backfill
 * for a coach approved before the checklist existed (they never see it).
 * Idempotent — an existing row is left untouched.
 */
export async function ensureCoachOnboardingProgress(
  coachId: string,
  opts?: { completedAt?: string },
): Promise<void> {
  const env = await getEnvAsync();
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_onboarding_progress (id, coach_id, completed_at)
         VALUES (?, ?, ?)
         ON CONFLICT(coach_id) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), coachId, opts?.completedAt ?? null)
      .run();
  } catch (err) {
    // The checklist is a nudge, never a gate — failures must not break the
    // approval / dashboard path that called this.
    log.error("ensure_progress_failed", { coachId, err });
  }
}

/**
 * Flip one step to done. Fire-and-forget by design: call as
 * `void markCoachOnboardingStep(...)` from the action's write path. Swallows
 * errors (including "table not yet migrated") — onboarding progress must
 * never break the real action. No-op when the row doesn't exist (the coach
 * predates the checklist, or the actor isn't a coach — e.g. code connect by
 * a customer to a legacy coach).
 */
export async function markCoachOnboardingStep(
  coachId: string,
  step: CoachOnboardingStep,
): Promise<void> {
  const column = STEP_COLUMNS[step];
  try {
    const env = await getEnvAsync();
    await env.DB_CORE
      .prepare(
        `UPDATE coach_onboarding_progress
         SET ${column} = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE coach_id = ? AND ${column} = 0`,
      )
      .bind(coachId)
      .run();
  } catch (err) {
    log.error("mark_step_failed", { coachId, step, err });
  }
}

export interface CoachOnboardingChecklistState {
  progress: CoachOnboardingProgress;
  /** Whether the "Create your custom template" step applies: the coach's
   *  default method is custom, or their application preference was custom
   *  (the default stays plan_ahead until a template exists, so the
   *  preference is what signals a custom-method coach pre-template). */
  customStepApplicable: boolean;
  /** All applicable steps done — the UI shows "You're all set!". */
  allDone: boolean;
}

/**
 * Resolved checklist state for the dashboard + the REST progress route (one
 * code path so web and mobile can't drift). Returns null when the checklist
 * must not be shown: completed/dismissed, or no row (a coach approved before
 * the checklist existed — backfilled here as completed so it never appears
 * retroactively).
 */
export async function getCoachOnboardingChecklistState(
  coachId: string,
): Promise<CoachOnboardingChecklistState | null> {
  const progress = await getCoachOnboardingProgress(coachId);
  if (!progress) {
    // Pre-0091 coach: record a completed row so this stays a one-time check.
    await ensureCoachOnboardingProgress(coachId, { completedAt: new Date().toISOString() });
    return null;
  }
  if (progress.completedAt) return null;

  const env = await getEnvAsync();
  const [settings, profile] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT default_budget_method FROM coach_settings WHERE coach_id = ? LIMIT 1")
      .bind(coachId)
      .first<{ default_budget_method: string }>(),
    env.DB_CORE
      .prepare("SELECT preferred_budget_method FROM coach_profiles WHERE id = ? LIMIT 1")
      .bind(coachId)
      .first<{ preferred_budget_method: string | null }>(),
  ]);
  const customStepApplicable =
    settings?.default_budget_method === "custom" ||
    profile?.preferred_budget_method === "custom";

  const allDone =
    progress.stepMethodologySet &&
    progress.stepFirstClientInvited &&
    progress.stepFirstSessionNote &&
    (!customStepApplicable || progress.stepCustomTemplateCreated);

  return { progress, customStepApplicable, allDone };
}

/**
 * Dismiss the checklist permanently (also how "You're all set!" completion is
 * acknowledged). Idempotent — re-dismissing keeps the original timestamp.
 */
export async function dismissCoachOnboarding(coachId: string): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      `UPDATE coach_onboarding_progress
       SET completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE coach_id = ? AND completed_at IS NULL`,
    )
    .bind(coachId)
    .run();
}

/**
 * Existing-user budget-method migration (migration 0089).
 *
 * Users who predate the budget-method system have no budget_setup row. The
 * dashboard guard sends them to the one-time /app/welcome-back interstitial
 * (then to the standard method picker on later visits), and these helpers
 * track the two profile columns that drive it:
 *
 *   profiles.setup_prompted_at         — stamped the first time the
 *                                        interstitial is shown (once-only).
 *   profiles.setup_completed_migration — stamped 1 when a migration-path user
 *                                        completes setup (analytics only).
 *
 * Behavioral contract: specs/budget-methods.md ("Existing-user migration").
 */

import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";
import type { D1Queryable } from "@/lib/db/server-session";
import { track } from "@/lib/analytics/track";
import { trackEvent } from "@/lib/analytics/events";
import type { BudgetMethod } from "@/lib/budget-methods/types";

export interface SetupMigrationState {
  setupPromptedAt: string | null;
  setupCompletedMigration: boolean;
}

export async function dbGetSetupMigrationState(
  db: D1Queryable,
  userId: string,
): Promise<SetupMigrationState | null> {
  const row = await db
    .prepare(
      `SELECT setup_prompted_at, setup_completed_migration
       FROM profiles WHERE id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ setup_prompted_at: string | null; setup_completed_migration: number }>();
  if (!row) return null;
  return {
    setupPromptedAt:         row.setup_prompted_at,
    setupCompletedMigration: row.setup_completed_migration === 1,
  };
}

/** Stamp setup_prompted_at (first time only — a set value is never moved, so
 *  the interstitial redirect happens at most once per user). Returns true
 *  when this call did the stamping. */
export async function dbMarkSetupPrompted(db: D1Queryable, userId: string): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE profiles
       SET setup_prompted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND setup_prompted_at IS NULL`,
    )
    .bind(userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/** Stamp setup_completed_migration = 1 for users who completed setup via the
 *  migration path (prompted, not yet stamped). Returns true when this
 *  completion was a migration completion — callers use it to tag analytics.
 *  A no-op for normal new-user onboarding (setup_prompted_at IS NULL). */
export async function dbMarkMigrationSetupCompleted(
  db: D1Queryable,
  userId: string,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE profiles
       SET setup_completed_migration = 1
       WHERE id = ? AND setup_prompted_at IS NOT NULL AND setup_completed_migration = 0`,
    )
    .bind(userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/** Shared seam for the four method complete routes: stamp the migration
 *  completion (no-op for normal new-user onboarding) and fire the analytics
 *  event when this completion came through the migration path. Returns true
 *  in that case so callers can tag their audit metadata. */
export async function recordMigrationCompletionIfAny(
  core: D1Queryable,
  env: { ANALYTICS?: AnalyticsEngineDataset },
  userId: string,
  method: BudgetMethod,
): Promise<boolean> {
  const migrated = await dbMarkMigrationSetupCompleted(core, userId);
  if (migrated) {
    track(env, "budget_method_migration_completed", { userId, metadata: { method } });
    // Richer Gap-4 event: account age tells how long-dormant users fare in
    // the migration funnel. Best-effort — never blocks the completion.
    try {
      const profile = await core
        .prepare("SELECT created_at FROM profiles WHERE id = ? LIMIT 1")
        .bind(userId)
        .first<{ created_at: string | null }>();
      const createdMs = profile?.created_at ? Date.parse(profile.created_at) : NaN;
      trackEvent(env, "migration.completed", {
        user_id: userId,
        method,
        days_since_account_created: Number.isFinite(createdMs)
          ? Math.max(0, Math.round((Date.now() - createdMs) / 86_400_000))
          : 0,
      });
    } catch {
      // analytics only — swallow
    }
  }
  return migrated;
}

/**
 * Pure decision for the dashboard guard: where (if anywhere) to send a user
 * who loaded /app. Only consumers with NO active budget_setup row are
 * redirected — a row in progress keeps the Sprint-5 "Setup in progress"
 * dashboard card (specs/budget-methods.md), and coach/admin roles never
 * budget. First time → the welcome-back interstitial; afterwards → the
 * method picker (the universal start/resume entry, which itself redirects
 * locked users into their resolved flow).
 */
export function setupGuardRedirect(input: {
  role: string | null;
  hasActiveSetup: boolean;
  setupPromptedAt: string | null;
}): "/app/welcome-back" | "/app/onboarding/method" | null {
  if (input.role === "coach" || input.role === "admin") return null;
  if (input.hasActiveSetup) return null;
  return input.setupPromptedAt === null ? "/app/welcome-back" : "/app/onboarding/method";
}

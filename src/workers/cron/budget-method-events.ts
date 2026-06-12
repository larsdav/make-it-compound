/**
 * Daily analytics emitters for time-derived budget-method events (Gap 4) —
 * the events no request path can observe because they're defined by the
 * ABSENCE of an action:
 *
 *   onboarding.abandoned      — setup row still incomplete 24h after creation
 *   household.invite_expired  — invitation passed expires_at unaccepted
 *   migration.abandoned       — welcome-back prompt 7 days ago, still no
 *                               completed setup
 *
 * Once-only firing uses sliding one-day windows instead of per-row dedup
 * state: the cron runs daily, so selecting rows whose trigger timestamp falls
 * inside [threshold − 24h, threshold) emits each row exactly once. A missed
 * cron night drops that night's events (counters, not state — acceptable;
 * same trade-off as the other daily tasks).
 *
 * Fire-and-forget per the analytics rules: failures are logged, never
 * rethrown — runDailyCron's allSettled keeps the rest of the cron healthy
 * anyway, but a broken emitter shouldn't even mark the run failed.
 */

import type { AnalyticsEngineDataset, D1Database } from "@cloudflare/workers-types";
import { trackEvent } from "@/lib/analytics/events";
import { BUDGET_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.budget-method-events" });

interface BudgetMethodEventsEnv {
  DB_CORE: D1Database;
  ANALYTICS?: AnalyticsEngineDataset;
}

const DAY_MS = 86_400_000;
/** Bound per-run work; a backlog beyond this self-drains is impossible with
 *  the window approach, so the cap is purely a CPU guard. */
const SCAN_LIMIT = 5_000;

export async function emitBudgetMethodAnalytics(env: BudgetMethodEventsEnv): Promise<void> {
  await Promise.allSettled([
    emitOnboardingAbandoned(env),
    emitHouseholdInvitesExpired(env),
    emitMigrationAbandoned(env),
  ]);
}

/** Setups created 24–48h ago and still incomplete. The flows don't persist
 *  per-step progress, so last_completed_step is null. */
async function emitOnboardingAbandoned(env: BudgetMethodEventsEnv): Promise<void> {
  try {
    const now = Date.now();
    const windowEnd   = new Date(now - 1 * DAY_MS).toISOString();
    const windowStart = new Date(now - 2 * DAY_MS).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT user_id, budget_method, created_at FROM budget_setup
         WHERE completed_at IS NULL AND archived_at IS NULL AND cancelled_at IS NULL
           AND created_at >= ? AND created_at < ?
         LIMIT ?`,
      )
      .bind(windowStart, windowEnd, SCAN_LIMIT)
      .all<{ user_id: string; budget_method: string; created_at: string }>();

    for (const row of results ?? []) {
      if (!(BUDGET_METHODS as readonly string[]).includes(row.budget_method)) continue;
      trackEvent(env, "onboarding.abandoned", {
        user_id:             row.user_id,
        method:              row.budget_method as BudgetMethod,
        last_completed_step: null,
        hours_since_started: Math.max(0, Math.round((now - Date.parse(row.created_at)) / 3_600_000)),
      });
    }
    if (results?.length) log.info("onboarding_abandoned_emitted", { count: results.length });
  } catch (err) {
    log.error("onboarding_abandoned_failed", { err });
  }
}

/** Invitations that crossed expires_at unaccepted within the last day. */
async function emitHouseholdInvitesExpired(env: BudgetMethodEventsEnv): Promise<void> {
  try {
    const now = Date.now();
    const windowEnd   = new Date(now).toISOString();
    const windowStart = new Date(now - 1 * DAY_MS).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT invited_by FROM household_invitations
         WHERE accepted_at IS NULL AND expires_at >= ? AND expires_at < ?
         LIMIT ?`,
      )
      .bind(windowStart, windowEnd, SCAN_LIMIT)
      .all<{ invited_by: string }>();

    for (const row of results ?? []) {
      trackEvent(env, "household.invite_expired", { owner_id: row.invited_by });
    }
    if (results?.length) log.info("household_invites_expired_emitted", { count: results.length });
  } catch (err) {
    log.error("household_invites_expired_failed", { err });
  }
}

/** Welcome-back prompt shown 7–8 days ago with no completed setup since and
 *  no migration completion stamped. */
async function emitMigrationAbandoned(env: BudgetMethodEventsEnv): Promise<void> {
  try {
    const now = Date.now();
    const windowEnd   = new Date(now - 7 * DAY_MS).toISOString();
    const windowStart = new Date(now - 8 * DAY_MS).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT p.id FROM profiles p
         WHERE p.setup_prompted_at >= ? AND p.setup_prompted_at < ?
           AND p.setup_completed_migration = 0
           AND NOT EXISTS (
             SELECT 1 FROM budget_setup bs
             WHERE bs.user_id = p.id AND bs.archived_at IS NULL AND bs.cancelled_at IS NULL
               AND bs.completed_at IS NOT NULL
           )
         LIMIT ?`,
      )
      .bind(windowStart, windowEnd, SCAN_LIMIT)
      .all<{ id: string }>();

    for (const row of results ?? []) {
      trackEvent(env, "migration.abandoned", { user_id: row.id });
    }
    if (results?.length) log.info("migration_abandoned_emitted", { count: results.length });
  } catch (err) {
    log.error("migration_abandoned_failed", { err });
  }
}

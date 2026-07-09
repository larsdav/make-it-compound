/**
 * Compound Wrapped delivery cron (growth plan WS-14) — fired by the 09:00 UTC
 * dispatcher daily from Dec 26 through Dec 31. Per-user once-ever dedupe
 * (`wrapped-<year>`) makes the repeat firings free retries: a user missed on
 * the 26th (D1 blip, deploy) is picked up on a later day, and already-notified
 * users no-op.
 *
 * Cheap by design: the cron only runs the ACTIVITY GATE (distinct active
 * months in the ledger) per candidate — the full Wrapped aggregation happens
 * when the user opens /app/wrapped. Gates:
 *   • subscription active/trialing + onboarding completed (candidates query)
 *   • ≥ MIN_WRAPPED_MONTHS distinct months of transactions this year
 *   • in-app + push gated by `milestones_enabled` (it's a celebration);
 *     the email leg additionally respects `email_wins_enabled` and carries
 *     the wins unsubscribe channel (Wrapped is the year-scale win email).
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { Queue } from "@cloudflare/workers-types";
import { notify } from "@/lib/notifications";
import { getNotificationPrefs } from "@/lib/notification-prefs";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import { wrappedWindow, MIN_WRAPPED_MONTHS } from "@/lib/reports/annual";
import { ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.wrapped" });

const SCAN_LIMIT = 5_000;

export async function runWrappedCron(
  env: CompoundEnv & { EMAIL_QUEUE: Queue<unknown> },
): Promise<void> {
  const year = new Date().getUTCFullYear();
  const { from, to } = wrappedWindow(year);

  let candidates: Array<{ id: string; full_name: string | null; unsubscribe_token: string | null }>;
  try {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT p.id, p.full_name, p.unsubscribe_token
         FROM profiles p
         WHERE p.onboarding_completed_at IS NOT NULL
           AND ${ENGAGEMENT_ELIGIBLE_SQL}
         LIMIT ?`,
      )
      .bind(adminEmailBind(env), SCAN_LIMIT)
      .all<{ id: string; full_name: string | null; unsubscribe_token: string | null }>();
    candidates = results ?? [];
  } catch (err) {
    log.error("wrapped_candidate_scan_failed", { err });
    return;
  }

  let notified = 0;
  let emailed = 0;
  for (const user of candidates) {
    try {
      // Once-ever short-circuit BEFORE any per-user queries — most users are
      // already done by the 27th.
      const { notificationExists } = await import("@/lib/notifications");
      if (await notificationExists(user.id, `wrapped-${year}`, env)) continue;

      const prefs = await getNotificationPrefs(env.DB_CORE, user.id);
      if (!prefs.milestonesEnabled) continue;

      // Activity gate — a thin year gets no push (hollow is worse than silent).
      const scope = await getHouseholdReadScope(user.id, env);
      const txnSc = householdScopeSql(scope, "user_id");
      const months = await ledgerForUser(user.id, env)
        .prepare(
          `SELECT COUNT(DISTINCT substr(date, 1, 7)) AS m FROM transactions
           WHERE ${txnSc.whereClause} AND date >= ? AND date < ?`,
        )
        .bind(...txnSc.binds, from, to)
        .first<{ m: number }>();
      if ((months?.m ?? 0) < MIN_WRAPPED_MONTHS) continue;

      const id = await notify({
        userId:    user.id,
        type:      "system",
        title:     `Your ${year} Wrapped is ready 🎁`,
        body:      "A year of small money decisions, added up. See what compounded — and grab a share card that never shows your balances.",
        actionUrl: "/app/wrapped",
        metadata:  { subtype: "wrapped", year: String(year) },
        dedupeId:  `wrapped-${year}`,
      }, env);
      if (!id) continue;
      notified++;

      if (prefs.emailWinsEnabled && user.unsubscribe_token) {
        const firstName = (user.full_name?.split(" ")[0] ?? "there").trim() || "there";
        await env.EMAIL_QUEUE.send({
          type:      "wrapped",
          userId:    user.id,
          firstName,
          year,
          unsubToken: user.unsubscribe_token,
        });
        emailed++;
      }
    } catch (err) {
      log.warn("wrapped_user_failed", { userId: user.id, err });
    }
  }
  log.info("wrapped_cron_complete", { year, scanned: candidates.length, notified, emailed });
}

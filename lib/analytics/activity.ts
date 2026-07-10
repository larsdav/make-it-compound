/**
 * Active-user + retention queries over `user_activity_days` (migration 0128).
 *
 * The first app-owned DAU/WAU/retention measurement: Analytics Engine events
 * (`app_opened` etc.) are write-only time-series for aggregate dashboards, and
 * `last_active_at` is a mutated-in-place pointer — neither can answer "which
 * distinct days was this user active." These helpers read the append-only
 * day ledger instead. Founder-facing (admin engagement page); never on a
 * user-request hot path.
 *
 * All "today"/window math is UTC, matching the ledger's UTC `day` column.
 */

import type { D1Database } from "@cloudflare/workers-types";

export interface ActiveUserCounts {
  /** Distinct users active on the given UTC day. */
  dau: number;
  /** Distinct users active in the 7 UTC days ending on `day`. */
  wau: number;
  /** Distinct users active in the 30 UTC days ending on `day`. */
  mau: number;
  /** The UTC day the counts are anchored to (YYYY-MM-DD). */
  day: string;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function daysAgo(anchor: Date, n: number): string {
  return isoDay(new Date(anchor.getTime() - n * 86_400_000));
}

/** DAU / WAU / MAU anchored to `anchor` (default: now, UTC). */
export async function getActiveUserCounts(
  db: D1Database,
  anchor: Date = new Date(),
): Promise<ActiveUserCounts> {
  const day = isoDay(anchor);
  const row = await db
    .prepare(
      `SELECT
         COUNT(DISTINCT CASE WHEN day = ?1 THEN user_id END)  AS dau,
         COUNT(DISTINCT CASE WHEN day > ?2 THEN user_id END)  AS wau,
         COUNT(DISTINCT user_id)                               AS mau
       FROM user_activity_days
       WHERE day > ?3 AND day <= ?1`,
    )
    .bind(day, daysAgo(anchor, 7), daysAgo(anchor, 30))
    .first<{ dau: number; wau: number; mau: number }>();
  return { dau: row?.dau ?? 0, wau: row?.wau ?? 0, mau: row?.mau ?? 0, day };
}

export interface DailyActivePoint {
  day: string;
  count: number;
  webCount: number;
  mobileCount: number;
}

/** Per-day active-user series for the trailing `days` window, oldest first. */
export async function getDailyActiveSeries(
  db: D1Database,
  days = 30,
  anchor: Date = new Date(),
): Promise<DailyActivePoint[]> {
  const { results } = await db
    .prepare(
      `SELECT day,
              COUNT(*)                                            AS count,
              SUM(CASE WHEN platform = 'web'    THEN 1 ELSE 0 END) AS webCount,
              SUM(CASE WHEN platform = 'mobile' THEN 1 ELSE 0 END) AS mobileCount
       FROM user_activity_days
       WHERE day > ? AND day <= ?
       GROUP BY day
       ORDER BY day ASC`,
    )
    .bind(daysAgo(anchor, days), isoDay(anchor))
    .all<DailyActivePoint>();
  return (results ?? []).map((r) => ({
    day: r.day,
    count: r.count ?? 0,
    webCount: r.webCount ?? 0,
    mobileCount: r.mobileCount ?? 0,
  }));
}

export interface RetentionCohort {
  /** Monday (YYYY-MM-DD, UTC) of the signup week. */
  cohortWeek: string;
  /** Users whose profile was created in that week. */
  size: number;
  /**
   * retained[i] = distinct cohort members active in week i after signup
   * (week 0 = signup week). Entries only up to the last complete-ish week.
   */
  retained: number[];
}

/**
 * Weekly signup-cohort retention grid for cohorts starting in the trailing
 * `weeks` window. Week index = floor((activity day − cohort Monday)/7).
 * Activity before ledger rollout simply shows as 0 — annotate in the UI.
 */
export async function getWeeklyRetentionCohorts(
  db: D1Database,
  weeks = 8,
  anchor: Date = new Date(),
): Promise<RetentionCohort[]> {
  const since = daysAgo(anchor, weeks * 7);
  // Monday-of-week in SQLite: shift back (dow+6)%7 days, where %w is 0=Sunday.
  const mondayExpr = (col: string) =>
    `date(${col}, '-' || ((CAST(strftime('%w', ${col}) AS INTEGER) + 6) % 7) || ' days')`;

  const [sizes, activity] = await Promise.all([
    db
      .prepare(
        `SELECT ${mondayExpr("created_at")} AS cohortWeek, COUNT(*) AS size
         FROM profiles
         WHERE date(created_at) > ?
         GROUP BY cohortWeek`,
      )
      .bind(since)
      .all<{ cohortWeek: string; size: number }>(),
    db
      .prepare(
        `SELECT ${mondayExpr("p.created_at")} AS cohortWeek,
                CAST((julianday(a.day) - julianday(${mondayExpr("p.created_at")})) / 7 AS INTEGER) AS weekIndex,
                COUNT(DISTINCT a.user_id) AS active
         FROM profiles p
         JOIN user_activity_days a ON a.user_id = p.id
         WHERE date(p.created_at) > ? AND a.day >= date(p.created_at)
         GROUP BY cohortWeek, weekIndex`,
      )
      .bind(since)
      .all<{ cohortWeek: string; weekIndex: number; active: number }>(),
  ]);

  const byCohort = new Map<string, RetentionCohort>();
  for (const s of sizes.results ?? []) {
    byCohort.set(s.cohortWeek, { cohortWeek: s.cohortWeek, size: s.size, retained: [] });
  }
  for (const a of activity.results ?? []) {
    const cohort = byCohort.get(a.cohortWeek);
    if (!cohort || a.weekIndex < 0 || a.weekIndex > weeks) continue;
    cohort.retained[a.weekIndex] = a.active;
  }
  return [...byCohort.values()]
    .map((c) => ({ ...c, retained: Array.from(c.retained, (v) => v ?? 0) }))
    .sort((a, b) => a.cohortWeek.localeCompare(b.cohortWeek));
}

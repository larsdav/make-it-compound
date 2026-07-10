import type { Metadata } from "next";
import { getEnvAsync } from "@/lib/cf-context";
import { getActiveUserCounts, getDailyActiveSeries, getWeeklyRetentionCohorts } from "@/lib/analytics/activity";
import Heading from "@/components/ui/Heading";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Admin · Engagement",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const RETENTION_WEEKS = 8;

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** How many full 7-day periods have elapsed since a cohort's Monday (UTC). */
function weeksElapsedSince(cohortWeekIso: string): number {
  const cohortStart = Date.parse(`${cohortWeekIso}T00:00:00Z`);
  return Math.floor((Date.now() - cohortStart) / (7 * 86_400_000));
}

/**
 * Founder-facing DAU/WAU/MAU + retention view over `user_activity_days`
 * (migration 0128) — the first consumer of lib/analytics/activity.ts.
 * Mirrors the orphaned-items page's structure (no client component, no
 * PageShell — the admin routes hand-roll their own header, the (admin)
 * layout already gates access to role='admin' + ADMIN_EMAIL).
 */
export default async function EngagementPage() {
  const env = await getEnvAsync();

  const [counts, series, cohorts] = await Promise.all([
    getActiveUserCounts(env.DB_CORE),
    getDailyActiveSeries(env.DB_CORE, 30),
    getWeeklyRetentionCohorts(env.DB_CORE, RETENTION_WEEKS),
  ]);

  const maxDaily = Math.max(1, ...series.map((d) => d.count));
  // Newest cohort first — matches the "Recent Signups" recency-first convention.
  const displayCohorts = [...cohorts].reverse();
  const onBudgetSummary = series.length > 0
    ? `${formatDay(series[0]!.day)} – ${formatDay(series[series.length - 1]!.day)}`
    : null;

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <Heading level={1}>Engagement</Heading>
        <p className="text-sm text-gray-600 dark:text-ink-50/65 mt-2 max-w-2xl">
          Active users and signup-cohort retention, from the activity ledger. A reflective view for the
          founder — not a customer-facing surface.
        </p>
      </header>

      {/* ── DAU / WAU / MAU ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
        <Stat label="Daily Active" value={counts.dau} sub={`as of ${formatDay(counts.day)}`} />
        <Stat label="Weekly Active" value={counts.wau} sub="trailing 7 days" />
        <Stat label="Monthly Active" value={counts.mau} sub="trailing 30 days" />
      </div>

      {/* ── 30-day daily-active bar chart, web/mobile split ────────────── */}
      <Card className="p-6 mb-6">
        <div className="flex items-baseline justify-between mb-4 gap-4">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Daily Active Users · Last 30 Days</h2>
          <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-ink-50/65 shrink-0">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-brand-green dark:bg-pine-deep" aria-hidden="true" />
              Web
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-brand-gold" aria-hidden="true" />
              Mobile
            </span>
          </div>
        </div>
        {series.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">No activity recorded yet.</p>
        ) : (
          <>
            <p className="sr-only">
              Daily active users for {onBudgetSummary}, web versus mobile split, {series.length} days shown.
            </p>
            <div className="flex items-end gap-[3px] h-32" aria-hidden="true">
              {series.map((d) => (
                <div
                  key={d.day}
                  className="flex-1 h-full flex flex-col-reverse overflow-hidden rounded-t-[3px] bg-stone-100 dark:bg-ink-750"
                  title={`${formatDay(d.day)} — ${d.count} active (${d.webCount} web, ${d.mobileCount} mobile)`}
                >
                  <div className="w-full bg-brand-green dark:bg-pine-deep" style={{ height: `${(d.webCount / maxDaily) * 100}%` }} />
                  <div className="w-full bg-brand-gold" style={{ height: `${(d.mobileCount / maxDaily) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="flex justify-between text-xs text-gray-400 mt-2" aria-hidden="true">
              <span>{formatDay(series[0]!.day)}</span>
              <span>{formatDay(series[series.length - 1]!.day)}</span>
            </div>
          </>
        )}
      </Card>

      {/* ── Weekly retention cohorts ────────────────────────────────────── */}
      <Card className="p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Weekly Retention Cohorts</h2>
        <p className="text-xs text-gray-400 mb-4">
          % of each signup cohort active in the Nth week after signup. &ldquo;—&rdquo; = that week hasn&rsquo;t
          happened yet for that cohort.
        </p>
        {displayCohorts.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">No signup cohorts in this window.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-xs uppercase tracking-wider text-gray-500">
                <tr>
                  <th className="text-left px-3 py-2">Cohort</th>
                  <th className="text-left px-3 py-2">Size</th>
                  {Array.from({ length: RETENTION_WEEKS }, (_, i) => (
                    <th key={i} className="text-center px-2 py-2">W{i}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayCohorts.map((c) => {
                  const elapsed = weeksElapsedSince(c.cohortWeek);
                  return (
                    <tr key={c.cohortWeek} className="border-t border-stone-100 dark:border-white/8">
                      <td className="px-3 py-2.5 text-gray-500 dark:text-ink-50/65 text-xs whitespace-nowrap">
                        {formatDay(c.cohortWeek)}
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-brand-black dark:text-ink-50">{c.size}</td>
                      {Array.from({ length: RETENTION_WEEKS }, (_, i) => {
                        if (i > elapsed) {
                          return (
                            <td key={i} className="text-center px-2 py-2.5 text-gray-300 dark:text-ink-50/25">
                              —
                            </td>
                          );
                        }
                        const retained = c.retained[i] ?? 0;
                        const pct = c.size > 0 ? Math.round((retained / c.size) * 100) : 0;
                        const tone =
                          pct >= 40
                            ? "text-emerald-600 dark:text-emerald-400"
                            : pct >= 15
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-gray-500 dark:text-ink-50/50";
                        return (
                          <td
                            key={i}
                            className={`text-center px-2 py-2.5 font-medium ${tone}`}
                            title={`${retained} of ${c.size} active`}
                          >
                            {pct}%
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-xs text-gray-400">
          Activity ledger began 2026-07-09 — earlier cohorts show no activity.
        </p>
      </Card>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────

function Stat({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <Card className="p-5">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className="text-2xl font-bold text-brand-black dark:text-ink-50">{value.toLocaleString()}</p>
      {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
    </Card>
  );
}

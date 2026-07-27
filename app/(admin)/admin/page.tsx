import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import Card from "@/components/ui/Card";
import ProgressBar from "@/components/ui/ProgressBar";
import PageHeader from "@/components/app/PageHeader";
import HelpHint from "@/components/ui/HelpHint";
import CollapsibleSection from "@/components/ui/CollapsibleSection";
import {
  fetchCostMetrics,
  fetchEnrichMetrics,
  formatUsd,
  formatBytes,
  formatPct,
  COACH_DISTRIBUTION_BUCKETS,
  type CoachBucket,
} from "@/lib/admin/metrics";

export const metadata: Metadata = {
  title: "Admin · Platform",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const h = Math.floor(diffMs / 3_600_000);
  if (h < 1) return "< 1 h ago";
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

/**
 * Platform Overview — the landing page for /admin/*.
 *
 * Renders panels:
 *   1. Headline KPIs with 30-day growth deltas
 *   2. Activation funnel
 *   3. Trial conversion (current month)
 *   4. Plaid cost panel with needs-reauth drill-in
 *   5. Unit economics + infra with profit margin
 *   6. Compound for Coaches with distribution histogram + activation gap
 *   7. Recent Signups
 */
export default async function AdminOverviewPage() {
  const env     = await getEnvAsync();
  const admin   = createAdminClient();
  const [metrics, enrich] = await Promise.all([fetchCostMetrics(), fetchEnrichMetrics()]);

  interface RecentProfileRow {
    id: string;
    full_name: string | null;
    role: string;
    created_at: string;
    onboarding_completed_at: string | null;
  }

  const [pastDueRow, cancelledRow, recentRes, { data: authUsers }] = await Promise.all([
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'past_due'")
      .first<{ n: number }>(),
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'cancelled'")
      .first<{ n: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT id, full_name, role, created_at, onboarding_completed_at
         FROM profiles ORDER BY created_at DESC LIMIT 10`,
      )
      .all<RecentProfileRow>(),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);

  const pastDueCount   = pastDueRow?.n ?? 0;
  const cancelledCount = cancelledRow?.n ?? 0;
  const recentProfiles = recentRes.results ?? [];

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  // Alert-zone thresholds — drive cell colouring. Match the daily monitor.
  const emailWarn      = metrics.emailUsagePct      >= 0.8;
  const dbWarn         = metrics.dbUsagePct         >= 0.8;
  const plaidShareWarn = metrics.plaidPctOfMrr !== null && metrics.plaidPctOfMrr >= 0.10;

  // Funnel percentages relative to total signups (avoid div-by-zero)
  const funnelBase = metrics.funnelSignups || 1;
  const funnelSteps = [
    { label: "Signed Up",      count: metrics.funnelSignups,      pct: 100 },
    { label: "Onboarded",      count: metrics.funnelOnboarded,    pct: Math.round((metrics.funnelOnboarded / funnelBase) * 100) },
    { label: "Bank Connected", count: metrics.funnelBankConnected, pct: Math.round((metrics.funnelBankConnected / funnelBase) * 100) },
    { label: "Paying",         count: metrics.funnelPaying,        pct: Math.round((metrics.funnelPaying / funnelBase) * 100) },
  ];

  // Coach distribution — max count for bar scaling
  const distMax = Math.max(1, ...COACH_DISTRIBUTION_BUCKETS.map((b) => metrics.coachDistribution[b]));

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <PageHeader eyebrow="Admin" title="Platform Overview" />

      {/* ── KPIs with 30-day growth deltas ─────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
        <Stat
          label="Total Users"
          value={String(metrics.totalUsers)}
          delta={metrics.userGrowth}
          deltaLabel="vs 30d"
        />
        <Stat
          label="Active Subs"
          value={String(metrics.activeSubsTotal)}
          sub={`${metrics.activeSubsMonthly} mo · ${metrics.activeSubsAnnual} yr`}
          delta={metrics.subGrowth}
          deltaLabel="vs 30d"
        />
        <Stat
          label="In Trial"
          value={String(metrics.trialingSubs)}
          sub={metrics.compAccounts > 0 ? `+ ${metrics.compAccounts} comped` : undefined}
        />
        <Stat
          label="Combined MRR"
          value={formatUsd(metrics.combinedMrrUsd)}
          sub={`${formatUsd(metrics.mrrUsd)} consumer · ${formatUsd(metrics.coachMrrUsd)} coach`}
          delta={metrics.mrrGrowth}
          deltaLabel="vs 30d"
          deltaPrefix="$"
        />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        <SubStat label="Past Due"       value={pastDueCount}   tone="warn" />
        <SubStat label="Cancelled"      value={cancelledCount} tone="bad"  />
        <Stat
          label="Est. Profit Margin"
          value={formatPct(metrics.estimatedProfitMargin)}
          sub="after Plaid + Paddle"
          tone={
            metrics.estimatedProfitMargin === null ? undefined
            : metrics.estimatedProfitMargin < 0.4 ? "warn"
            : undefined
          }
        />
        <Link
          href="/admin/subscriptions"
          className="bg-stone-100 dark:bg-ink-750 hover:bg-stone-200 dark:hover:bg-ink-700 rounded-2xl px-5 py-4 transition-colors flex items-center justify-between"
        >
          <span className="text-sm font-semibold text-brand-black dark:text-ink-50">All subscriptions →</span>
        </Link>
      </div>

      {/* ── Activation funnel ───────────────────────────────────────────────── */}
      <Card className="p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-5">Activation Funnel</h2>
        <div className="space-y-3">
          {funnelSteps.map((step, i) => (
            <div key={step.label}>
              <div className="flex items-baseline justify-between mb-1">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">{step.label}</span>
                <span className="text-xs text-gray-400">{step.count.toLocaleString()} · {step.pct}%</span>
              </div>
              <ProgressBar
                value={step.pct}
                height="md"
                fillClassName={
                  i === 0 ? "bg-brand-gold"
                  : i === 1 ? "bg-emerald-400"
                  : i === 2 ? "bg-sky-400"
                  : "bg-violet-400"
                }
                aria-label={`${step.label}: ${step.count} (${step.pct}%)`}
              />
            </div>
          ))}
        </div>
      </Card>

      {/* ── Trial conversion (current month) ───────────────────────────────── */}
      <Card className="p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Trial Conversion · This Month</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Stat label="Started"   value={String(metrics.trialsStartedThisMonth)} />
          <Stat label="Converted" value={String(metrics.trialsConvertedThisMonth)} tone={metrics.trialsConvertedThisMonth > 0 ? undefined : undefined} />
          <Stat
            label="Conversion Rate"
            value={metrics.trialsStartedThisMonth > 0
              ? formatPct(metrics.trialsConvertedThisMonth / metrics.trialsStartedThisMonth)
              : "—"}
          />
          <Stat
            label="Still in Trial"
            value={String(metrics.trialsStartedThisMonth - metrics.trialsConvertedThisMonth > 0
              ? metrics.trialsStartedThisMonth - metrics.trialsConvertedThisMonth
              : 0)}
            sub="started this month"
          />
        </div>
      </Card>

      {/* ── Unit economics + infra ──────────────────────────────────────────── */}
      <Card className="p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Unit Economics &amp; Infra</h2>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <Stat
            label="Est. Paddle fees / mo"
            value={formatUsd(metrics.processorFeesUsd)}
            sub={`5% + $0.50 × ${metrics.activeSubsMonthly} monthly`}
          />
          <Stat
            label="Emails This Month"
            value={`${metrics.emailSendsThisMonth.toLocaleString()} / ${metrics.emailPlanLimit.toLocaleString()}`}
            sub={formatPct(metrics.emailUsagePct)}
            tone={emailWarn ? "warn" : undefined}
          />
          <Stat
            label="DB size"
            value={formatBytes(metrics.dbSizeBytes)}
            sub={metrics.metricsDbSizeAt
              ? `${formatPct(metrics.dbUsagePct)} of ${formatBytes(metrics.dbSizeLimitBytes)} · ${timeAgo(metrics.metricsDbSizeAt)}`
              : `${formatPct(metrics.dbUsagePct)} of ${formatBytes(metrics.dbSizeLimitBytes)} · not yet measured`}
            tone={dbWarn ? "warn" : undefined}
          />
        </div>
      </Card>

      {/* ── Compound for Coaches ────────────────────────────────────────────── */}
      <Card className="p-6 mb-6">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Compound for Coaches</h2>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <Stat label="Approved Coaches"  value={String(metrics.coachesApproved)} />
          <Stat
            label="Revenue / Coach"
            value={metrics.revenuePerCoach !== null ? formatUsd(metrics.revenuePerCoach) : "—"}
            sub="avg coach MRR"
          />
          <Stat label="Coach MRR"         value={formatUsd(metrics.coachMrrUsd)} />
          <Stat
            label="Coaches at Limit"
            value={String(metrics.coachesAtClientLimit)}
            tone={metrics.coachesAtClientLimit > 0 ? "warn" : undefined}
            sub={metrics.coachesAtClientLimit > 0 ? "upgrade opportunity" : undefined}
          />
        </div>

        {/* Coach activation gap */}
        {metrics.coachActivationGap > 0 && (
          <div className="mb-5 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700">
            <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
              {metrics.coachActivationGap} approved coach{metrics.coachActivationGap === 1 ? "" : "es"} (30d+) with zero active clients —
              consider a follow-up nudge via <Link href="/admin/coaches" className="underline">Coaches</Link>.
            </p>
          </div>
        )}

        {/* Client distribution histogram */}
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Client Count Distribution</p>
          <div className="space-y-2">
            {COACH_DISTRIBUTION_BUCKETS.map((bucket: CoachBucket) => {
              const count = metrics.coachDistribution[bucket];
              const widthPct = distMax > 0 ? Math.round((count / distMax) * 100) : 0;
              return (
                <div key={bucket} className="flex items-center gap-3">
                  <span className="text-xs font-mono text-gray-400 w-8 text-right">{bucket}</span>
                  <ProgressBar
                    value={count}
                    max={distMax}
                    height="lg"
                    fillClassName="bg-brand-gold/70"
                    className="flex-1"
                    aria-label={`${bucket} clients: ${count} coaches`}
                  />
                  <span className="text-xs text-gray-500 w-5">{count}</span>
                </div>
              );
            })}
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-10">
        <QuickLink href="/admin/clients" label="My Clients" description="Customers connected via your coach code" />
        <QuickLink href="/admin/coaches" label="Coaches"    description="All coaches on the platform" />
        <QuickLink href="/admin/recurring-streams" label="Recurring Streams" description="Plaid-detected recurring streams (debug)" />
        <QuickLink href="/admin/testimonials" label="Testimonials" description="Review member stories for the homepage" />
        <QuickLink href="/admin/engagement" label="Engagement" description="DAU/WAU/MAU and signup-cohort retention" />
        <QuickLink href="/admin/search-analytics" label="Search Analytics" description="Top + zero-result content searches, blog-answer rate" />
      </div>

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Recent Signups</h2>
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] text-sm">
            <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500">
              <tr>
                <th className="text-left px-6 py-3">Name</th>
                <th className="text-left px-6 py-3">Email</th>
                <th className="text-left px-6 py-3">Joined</th>
                <th className="text-left px-6 py-3">Onboarded</th>
                <th className="text-left px-6 py-3">Role</th>
              </tr>
            </thead>
            <tbody>
              {recentProfiles.map((p) => (
                <tr key={p.id} className="border-t border-stone-100 dark:border-white/8">
                  <td className="px-6 py-3 text-brand-black dark:text-ink-50">{p.full_name ?? "—"}</td>
                  <td className="px-6 py-3 text-gray-500">{emailMap.get(p.id) ?? "—"}</td>
                  <td className="px-6 py-3 text-gray-500">{formatDate(p.created_at)}</td>
                  <td className="px-6 py-3 text-gray-500">{p.onboarding_completed_at ? "✓" : "—"}</td>
                  <td className="px-6 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 dark:bg-ink-750 capitalize">{p.role}</span>
                  </td>
                </tr>
              ))}
              {recentProfiles.length === 0 && (
                <tr><td colSpan={5} className="px-6 py-8 text-center text-sm text-gray-500">No users yet.</td></tr>
              )}
            </tbody>
          </table>
          </div>
        </Card>
      </section>

      {/* ── Diagnostics (debug/cost drill-ins, collapsed by default) ───────── */}
      <CollapsibleSection
        title="Diagnostics"
        trailing={
          <span className="text-xs font-normal text-gray-400">
            Plaid cost · merchant enrichment · unit-economics outliers
          </span>
        }
        shadow={false}
        summaryPadding="dense"
        className="mt-10"
        bodyClassName="space-y-6 border-t border-stone-100 dark:border-white/8 px-6 pb-6 pt-6"
      >
          {/* ── Plaid cost ────────────────────────────────────────────────── */}
          <Card className="p-6">
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Plaid Cost</h2>
              <p className="text-xs text-gray-400">
                @ ${metrics.plaidCostPerAccount.toFixed(2)}/account — set <code>PLAID_COST_PER_ACCOUNT</code> to refine
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Stat label="Active Accounts"   value={String(metrics.activePlaidAccounts)} sub="cost is billed per account" />
              <Stat label="Active Items"      value={String(metrics.activeItems)} />
              <Stat label="Needs Reauth"      value={String(metrics.needsReauthItems)} />
              <Stat label="Est. Monthly Cost" value={formatUsd(metrics.plaidMonthlyCost)} />
              <Stat
                label="Avg Accounts / User"
                value={metrics.avgAccountsPerUser > 0 ? metrics.avgAccountsPerUser.toFixed(2) : "—"}
              />
              <Stat
                label={<>Avg Items / User<HelpHint label="What is Avg Items / User?">
                  Average number of separate Plaid bank connections (Items) per active user. Users who
                  link multiple banks drive up per-account cost faster than raw user growth.
                </HelpHint></>}
                value={metrics.avgItemsPerUser > 0 ? metrics.avgItemsPerUser.toFixed(2) : "—"}
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
              <Stat
                label="Per Paying User"
                value={metrics.plaidPerPayingUser === null ? "—" : formatUsd(metrics.plaidPerPayingUser)}
              />
              <Stat
                label={<>% of MRR<HelpHint label="What is % of MRR?">
                  Plaid&apos;s estimated monthly cost as a share of Monthly Recurring Revenue — a rough
                  gauge of how much of each subscription dollar goes to the bank-data provider.
                </HelpHint></>}
                value={formatPct(metrics.plaidPctOfMrr)}
                tone={plaidShareWarn ? "warn" : undefined}
              />
            </div>

            {/* Needs-reauth drill-in */}
            {metrics.needsReauthItems > 0 && (
              <details className="mt-4 group/inner">
                <summary className="text-xs text-amber-700 dark:text-amber-400 cursor-pointer list-none flex items-center gap-1 select-none">
                  <span className="group-open/inner:hidden">▶</span>
                  <span className="hidden group-open/inner:inline">▼</span>
                  {metrics.needsReauthItems} item{metrics.needsReauthItems === 1 ? "" : "s"} stuck in needs_reauth — still incurring Plaid cost.
                  {metrics.needsReauthUserIds.length > 0 && " Expand to see affected users."}
                </summary>
                {metrics.needsReauthUserIds.length > 0 && (
                  <div className="mt-3 space-y-1">
                    {metrics.needsReauthUserIds.map((uid) => {
                      const email = emailMap.get(uid);
                      return (
                        <div key={uid} className="flex items-center gap-3 text-xs">
                          <Link
                            href={`/admin/users`}
                            className="font-mono text-gray-500 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
                            title={uid}
                          >
                            {uid.slice(0, 8)}…
                          </Link>
                          <span className="text-gray-400">{email ?? "email unavailable"}</span>
                        </div>
                      );
                    })}
                    {metrics.needsReauthItems > metrics.needsReauthUserIds.length && (
                      <p className="text-xs text-gray-400 pt-1">
                        + {metrics.needsReauthItems - metrics.needsReauthUserIds.length} more —{" "}
                        <Link href="/admin/users" className="underline">View All Users</Link>
                      </p>
                    )}
                  </div>
                )}
              </details>
            )}

            {metrics.unresolvedOrphanedItems > 0 && (
              <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
                {metrics.unresolvedOrphanedItems} orphaned item{metrics.unresolvedOrphanedItems === 1 ? "" : "s"} —
                Plaid Items belonging to cancelled-subscription users.{" "}
                <Link href="/admin/orphaned-items" className="underline">Review</Link>
              </p>
            )}
          </Card>

          {/* ── Merchant enrichment cache ─────────────────────────────────── */}
          <Card className="p-6">
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Merchant Enrichment Cache</h2>
              <p className="text-xs text-gray-400">
                Plaid Enrich · global cross-user cache — higher hit rate keeps per-txn cost sublinear
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Stat
                label="Cache Hit Rate"
                value={formatPct(enrich.cacheHitRate)}
                sub={`${enrich.totalCacheHits.toLocaleString()} hits · ${enrich.totalMerchants.toLocaleString()} merchants`}
                tone={
                  enrich.cacheHitRate === null ? undefined
                  : enrich.cacheHitRate < 0.7 ? "warn"
                  : undefined
                }
              />
              <Stat
                label="Enriched (ok)"
                value={enrich.statusCounts.ok.toLocaleString()}
                sub={`${enrich.statusCounts.disabled.toLocaleString()} disabled`}
              />
              <Stat
                label="Pending / failed"
                value={`${enrich.statusCounts.pending.toLocaleString()} / ${enrich.statusCounts.failed.toLocaleString()}`}
                sub="queued · errored"
                tone={enrich.statusCounts.failed > 0 ? "warn" : undefined}
              />
              <Stat
                label="Enrich · last 7d"
                value={`${enrich.enrich7dOk.toLocaleString()} calls`}
                sub={`${formatUsd(enrich.enrich7dCostUsd)} · ${enrich.enrich7dFailed.toLocaleString()} failed`}
              />
            </div>
          </Card>

          {/* ── Unit economics outliers ───────────────────────────────────── */}
          <Card className={`p-5 ${metrics.usersOverItemThreshold.length > 0 ? "ring-1 ring-amber-300 dark:ring-amber-600" : ""}`}>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
              Outliers (&gt;5 Plaid items)<HelpHint label="What is Outliers?">
                Users with more than five separate Plaid Item connections — an unusually high bank
                count worth a manual look, since cost is billed per connected account.
              </HelpHint>
            </p>
            <p className={`text-2xl font-bold ${metrics.usersOverItemThreshold.length > 0 ? "text-amber-600" : "text-brand-black dark:text-ink-50"}`}>
              {metrics.usersOverItemThreshold.length}
            </p>
            {metrics.usersOverItemThreshold.length > 0 ? (
              <details className="mt-2 group/inner">
                <summary className="text-xs text-amber-600 cursor-pointer list-none flex items-center gap-1 select-none">
                  <span className="group-open/inner:hidden">▶</span>
                  <span className="hidden group-open/inner:inline">▼</span>
                  review needed
                </summary>
                <div className="mt-2 space-y-1">
                  {metrics.usersOverItemThreshold.map((u) => (
                    <div key={u.userId} className="flex items-center gap-2 text-xs">
                      <span className="font-mono text-gray-500" title={u.userId}>{u.userId.slice(0, 8)}…</span>
                      <span className="text-amber-600 font-semibold">{u.items} items</span>
                      <span className="text-gray-400">{emailMap.get(u.userId) ?? ""}</span>
                    </div>
                  ))}
                </div>
              </details>
            ) : (
              <p className="text-xs text-gray-400 mt-1">No Outliers</p>
            )}
          </Card>
      </CollapsibleSection>
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function Delta({ value, prefix = "" }: { value: number; prefix?: string }) {
  if (value === 0) return <span className="text-xs text-gray-400">No Change</span>;
  const positive = value > 0;
  return (
    <span className={`text-xs font-semibold ${positive ? "text-emerald-600" : "text-rose-600"}`}>
      {positive ? "▲" : "▼"} {prefix}{Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 2 })}
    </span>
  );
}

function Stat({
  label,
  value,
  sub,
  tone,
  delta,
  deltaLabel,
  deltaPrefix,
}: {
  label: ReactNode;
  value: string;
  sub?: string;
  tone?: "warn" | "bad";
  delta?: number | null;
  deltaLabel?: string;
  deltaPrefix?: string;
}) {
  const valueTone = tone === "bad" ? "text-rose-600" : tone === "warn" ? "text-amber-600" : "text-brand-black dark:text-ink-50";
  return (
    <Card className="p-5">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${valueTone}`}>{value}</p>
      {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
      {delta !== undefined && delta !== null && (
        <p className="mt-1.5 flex items-center gap-1">
          <Delta value={delta} prefix={deltaPrefix} />
          {deltaLabel && <span className="text-xs text-gray-400">{deltaLabel}</span>}
        </p>
      )}
    </Card>
  );
}

function SubStat({ label, value, tone }: { label: string; value: number; tone: "ok" | "warn" | "bad" }) {
  const toneClass = tone === "bad" ? "text-rose-600" : tone === "warn" ? "text-amber-600" : "text-emerald-600";
  return (
    <Card className="p-5">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${toneClass}`}>{value}</p>
    </Card>
  );
}

function QuickLink({ href, label, description }: { href: string; label: string; description: string }) {
  return (
    <Link
      href={href}
      className="bg-white dark:bg-ink-800 hover:bg-stone-50 dark:hover:bg-ink-750 rounded-2xl p-5 shadow-sm transition-colors block"
    >
      <p className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">{label} →</p>
      <p className="text-xs text-gray-500">{description}</p>
    </Link>
  );
}

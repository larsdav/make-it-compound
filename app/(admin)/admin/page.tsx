import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import {
  fetchCostMetrics,
  formatUsd,
  formatBytes,
  formatPct,
} from "@/lib/admin/metrics";
import { PlaidBackfillButton } from "./PlaidBackfillButton";

export const metadata: Metadata = {
  title: "Admin · Platform",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * Platform Overview — the landing page for /admin/*.
 *
 * Renders three panels:
 *   1. Headline KPIs (users + subs + MRR)
 *   2. Plaid cost panel (active items, est. cost, avg per user)
 *   3. Unit economics + infra usage (Stripe fees, email, DB size, outliers)
 *
 * Each metric is computed by lib/admin/metrics.fetchCostMetrics. Threshold
 * detection and email alerting for the same metrics live in the daily
 * cost-monitor edge function — this page is read-only.
 */
export default async function AdminOverviewPage() {
  const env     = await getEnvAsync();
  const admin   = createAdminClient();
  const metrics = await fetchCostMetrics();

  interface RecentProfileRow {
    id: string;
    full_name: string | null;
    role: string;
    created_at: string;
    onboarding_completed_at: string | null;
  }

  const [totalUsersRow, pastDueRow, cancelledRow, recentRes, { data: authUsers }] = await Promise.all([
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM profiles").first<{ n: number }>(),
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

  const totalUsers     = totalUsersRow?.n ?? 0;
  const pastDueCount   = pastDueRow?.n ?? 0;
  const cancelledCount = cancelledRow?.n ?? 0;
  const recentProfiles = recentRes.results ?? [];

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  // Alert-zone thresholds — drive cell colouring. Match the daily monitor.
  const emailWarn = metrics.emailUsagePct >= 0.8;
  const dbWarn    = metrics.dbUsagePct    >= 0.8;
  const plaidShareWarn = metrics.plaidPctOfMrr !== null && metrics.plaidPctOfMrr >= 0.10;

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Platform Overview</h1>
      </header>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Stat label="Total users" value={String(totalUsers)} />
        <Stat label="Active subs" value={String(metrics.activeSubsTotal)} sub={`${metrics.activeSubsMonthly} mo · ${metrics.activeSubsAnnual} yr`} />
        <Stat label="In trial"    value={String(metrics.trialingSubs)} />
        <Stat label="Est. MRR"    value={formatUsd(metrics.mrrUsd)} />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        <SubStat label="Past due"  value={pastDueCount}  tone="warn" />
        <SubStat label="Cancelled" value={cancelledCount} tone="bad" />
        <Link href="/admin/subscriptions" className="md:col-span-2 bg-stone-100 dark:bg-gray-800 hover:bg-stone-200 dark:hover:bg-gray-700 rounded-2xl px-5 py-4 transition-colors flex items-center justify-between">
          <span className="text-sm font-semibold text-brand-black dark:text-white">All subscriptions →</span>
        </Link>
      </div>

      {/* Plaid cost */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-6">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Plaid Cost</h2>
          <p className="text-xs text-slate-400">
            @ ${metrics.plaidCostPerItem.toFixed(2)}/item — set <code>PLAID_COST_PER_ITEM</code> to refine
          </p>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Stat label="Active items"      value={String(metrics.activeItems)} />
          <Stat label="Needs reauth"      value={String(metrics.needsReauthItems)} />
          <Stat label="Est. monthly cost" value={formatUsd(metrics.plaidMonthlyCost)} />
          <Stat
            label="Avg items / user"
            value={metrics.avgItemsPerUser > 0 ? metrics.avgItemsPerUser.toFixed(2) : "—"}
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
          <Stat
            label="Per paying user"
            value={metrics.plaidPerPayingUser === null ? "—" : formatUsd(metrics.plaidPerPayingUser)}
          />
          <Stat
            label="% of MRR"
            value={formatPct(metrics.plaidPctOfMrr)}
            tone={plaidShareWarn ? "warn" : undefined}
          />
        </div>
        {metrics.needsReauthItems > 0 && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
            {metrics.needsReauthItems} item{metrics.needsReauthItems === 1 ? "" : "s"} stuck in
            needs_reauth — these still incur Plaid cost. Consider following up with affected users.
          </p>
        )}
        {metrics.unresolvedOrphanedItems > 0 && (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
            {metrics.unresolvedOrphanedItems} orphaned item{metrics.unresolvedOrphanedItems === 1 ? "" : "s"} —
            Plaid Items belonging to cancelled-subscription users.{" "}
            <Link href="/admin/orphaned-items" className="underline">Review</Link>
          </p>
        )}
      </section>

      {/* Unit economics + infra */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-4">Unit Economics &amp; Infra</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Stat
            label="Est. Stripe fees / mo"
            value={formatUsd(metrics.stripeFeesUsd)}
            sub={`2.9% + $0.30 × ${metrics.activeSubsMonthly} monthly`}
          />
          <Stat
            label="Emails this month"
            value={`${metrics.emailSendsThisMonth.toLocaleString()} / ${metrics.emailPlanLimit.toLocaleString()}`}
            sub={formatPct(metrics.emailUsagePct)}
            tone={emailWarn ? "warn" : undefined}
          />
          <Stat
            label="DB size"
            value={formatBytes(metrics.dbSizeBytes)}
            sub={`${formatPct(metrics.dbUsagePct)} of ${formatBytes(metrics.dbSizeLimitBytes)}`}
            tone={dbWarn ? "warn" : undefined}
          />
          <Stat
            label="Outliers (>5 items)"
            value={String(metrics.usersOverItemThreshold.length)}
            sub={metrics.usersOverItemThreshold.length === 0 ? "no outliers" : "review needed"}
            tone={metrics.usersOverItemThreshold.length > 0 ? "warn" : undefined}
          />
        </div>
      </section>

      {/* Compound for Coaches */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-10">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Compound for Coaches</h2>
          {metrics.pendingCoachApplications > 0 && (
            <Link href="/admin/applications" className="text-xs font-semibold text-rose-700 underline">
              {metrics.pendingCoachApplications} pending →
            </Link>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Stat label="Approved coaches"  value={String(metrics.coachesApproved)} />
          <Stat label="Coaches at limit"   value={String(metrics.coachesAtClientLimit)} tone={metrics.coachesAtClientLimit > 0 ? "warn" : undefined} sub={metrics.coachesAtClientLimit > 0 ? "upgrade opportunity" : undefined} />
          <Stat label="Coach MRR"          value={formatUsd(metrics.coachMrrUsd)} />
          <Stat label="Combined MRR"        value={formatUsd(metrics.combinedMrrUsd)} sub={`${formatUsd(metrics.mrrUsd)} consumer · ${formatUsd(metrics.coachMrrUsd)} coach`} />
        </div>
      </section>

      <PlaidBackfillButton />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-10">
        <QuickLink href="/admin/clients"        label="My clients"       description="Customers connected via your coach code" />
        <QuickLink href="/admin/coaches"        label="Coaches"          description="All coaches on the platform" />
        <QuickLink href="/admin/applications"   label="Applications"     description="Pending coach applications" />
        <QuickLink href="/admin/feature-flags"  label="Feature flags"    description="Toggle features without redeploying" />
      </div>

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Recent Signups</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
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
                <tr key={p.id} className="border-t border-stone-100 dark:border-gray-800">
                  <td className="px-6 py-3 text-brand-black dark:text-white">{p.full_name ?? "—"}</td>
                  <td className="px-6 py-3 text-slate-500">{emailMap.get(p.id) ?? "—"}</td>
                  <td className="px-6 py-3 text-slate-500">{formatDate(p.created_at)}</td>
                  <td className="px-6 py-3 text-slate-500">{p.onboarding_completed_at ? "✓" : "—"}</td>
                  <td className="px-6 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 dark:bg-gray-800">{p.role}</span>
                  </td>
                </tr>
              ))}
              {recentProfiles.length === 0 && (
                <tr><td colSpan={5} className="px-6 py-8 text-center text-sm text-slate-500">No users yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" | "bad" }) {
  const valueTone = tone === "bad" ? "text-rose-600" : tone === "warn" ? "text-amber-600" : "text-brand-black dark:text-white";
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${valueTone}`}>{value}</p>
      {sub && <p className="text-xs text-slate-400 mt-1">{sub}</p>}
    </div>
  );
}

function SubStat({ label, value, tone }: { label: string; value: number; tone: "ok" | "warn" | "bad" }) {
  const toneClass = tone === "bad" ? "text-rose-600" : tone === "warn" ? "text-amber-600" : "text-emerald-600";
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${toneClass}`}>{value}</p>
    </div>
  );
}

function QuickLink({ href, label, description }: { href: string; label: string; description: string }) {
  return (
    <Link
      href={href}
      className="bg-white dark:bg-gray-900 hover:bg-stone-50 dark:hover:bg-gray-800 rounded-2xl p-5 shadow-sm transition-colors block"
    >
      <p className="text-sm font-bold text-brand-black dark:text-white mb-1">{label} →</p>
      <p className="text-xs text-slate-500">{description}</p>
    </Link>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getCoachInsights } from "@/lib/coach/insights";
import HelpHint from "@/components/ui/HelpHint";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { fmtCentsRound } from "@/lib/format";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Coach · Insights",
  robots: { index: false, follow: false },
};

// Dynamic — the cache is INSIDE getCoachInsights (KV, 15min).
// Rendering "dynamic" lets the streaming skeleton show on first hit
// instead of caching the page render itself.
export const dynamic = "force-dynamic";

const fmtUsd = fmtCentsRound;

export default async function CoachInsightsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const insights = await getCoachInsights(user.id);

  const histogramTotal =
    insights.budgetHealthHistogram.onTrack +
    insights.budgetHealthHistogram.needsAttention +
    insights.budgetHealthHistogram.noData;

  return (
    <PageShell width="full">
      <PageHeader
        eyebrow="Coach"
        title={
          <>
            Book of Business
            <HelpHint label="What is this?" learnMoreHref="/help/coach-insights">
              Aggregate signals across every client connected to you. Refreshes every 15 minutes
              and never leaves Cloudflare. Individual client data stays in their own dashboard —
              this view only shows roll-ups.
            </HelpHint>
          </>
        }
        description={
          <>
            {insights.totalClients} client{insights.totalClients === 1 ? "" : "s"}
            {insights.clientsSampled < insights.totalClients && (
              <span> · sampled {insights.clientsSampled} for live metrics</span>
            )}
            {insights.fromCache && <span className="ml-2 text-xs text-gray-500 dark:text-ink-50/65">(cached)</span>}
          </>
        }
      />

      {insights.totalClients === 0 ? (
        <div className="bg-white dark:bg-ink-800 rounded-2xl p-10 text-center">
          <p className="text-gray-500 dark:text-ink-50/65 mb-4">
            You haven&apos;t connected any clients yet.
          </p>
          <Link href="/coach/invite" className="inline-block px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85">
            Invite Your First Client
          </Link>
        </div>
      ) : (
        <>
          {/* Headline stat grid — responsive: 2-up on mobile, 4-up on desktop */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
            <Stat
              label="Combined Net Worth"
              value={fmtUsd(insights.combinedNetWorthCents)}
              sub={`${fmtUsd(insights.combinedAssetsCents)} assets · ${fmtUsd(insights.combinedDebtsCents)} debt`}
              tooltip="Sum of every connected client's assets minus debts. Read-only — clients see only their own numbers."
            />
            <Stat
              label="Aggregate Savings Rate"
              value={insights.aggregateSavingsRate === null
                ? "—"
                : `${Math.round(insights.aggregateSavingsRate * 100)}%`}
              sub={`This month: ${fmtUsd(insights.combinedMonthlyIncomeCents - insights.combinedMonthlyExpenseCents)} saved`}
              tooltip="(Combined income − combined expense) ÷ combined income for the current month."
            />
            <Stat
              label="Hitting Savings Goals"
              value={`${insights.clientsHittingSavingsGoals} / ${insights.clientsSampled}`}
              sub="≥100% of target"
            />
            <Stat
              label="Active Last 7 Days"
              value={`${insights.clientsActiveLast7Days} / ${insights.clientsSampled}`}
              sub="Opened the app or checked notifications"
              tone={insights.clientsActiveLast7Days < Math.ceil(insights.clientsSampled / 2) ? "warn" : undefined}
              href="/coach?filter=inactive"
              hrefLabel="See Inactive Clients"
            />
          </div>

          {/* Budget health histogram */}
          <section className="bg-white dark:bg-ink-800 rounded-2xl p-6 mb-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
              Budget Health
            </h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">
              Derived from bank-sync status + whether a current-month budget exists.
            </p>
            {histogramTotal === 0 ? (
              <p className="text-sm text-gray-500 dark:text-ink-50/65 italic">No data yet.</p>
            ) : (
              <div className="space-y-3">
                <HistogramRow
                  label="On Track" count={insights.budgetHealthHistogram.onTrack}
                  total={histogramTotal} barClass="bg-emerald-500"
                />
                <HistogramRow
                  label="Needs Attention" count={insights.budgetHealthHistogram.needsAttention}
                  total={histogramTotal} barClass="bg-amber-500"
                />
                <HistogramRow
                  label="No Data" count={insights.budgetHealthHistogram.noData}
                  total={histogramTotal} barClass="bg-stone-300 dark:bg-ink-650"
                />
              </div>
            )}
          </section>

          {/* Re-auth alerts (high-priority, full width) */}
          {insights.clientsNeedingReauth > 0 && (
            <div
              className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-2xl p-5 mb-6"
              role="alert"
            >
              <p className="text-sm font-semibold text-rose-900 dark:text-rose-200">
                {insights.clientsNeedingReauth} client{insights.clientsNeedingReauth === 1 ? "" : "s"} need to reconnect their bank.
              </p>
              <p className="text-xs text-rose-700 dark:text-rose-300 mt-1">
                Until they re-auth, their transaction data is stale. Use the per-client view to nudge.
              </p>
              <Link
                href="/coach?filter=needs_attention"
                className="inline-block mt-3 text-xs font-semibold text-rose-900 dark:text-rose-200 underline"
              >
                View Affected Clients →
              </Link>
            </div>
          )}

          {/* Top merchants across all clients */}
          {insights.topMerchantsAcrossClients.length > 0 && (
            <section className="bg-white dark:bg-ink-800 rounded-2xl p-6">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
                Top Merchants This Month
              </h2>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">
                Aggregate spending across your book of business. Useful for spotting category
                themes worth discussing in your next session.
              </p>
              <ul className="space-y-2">
                {insights.topMerchantsAcrossClients.map((m) => (
                  <li key={m.merchant} className="flex items-baseline justify-between gap-3 py-1.5 border-t border-stone-100 dark:border-white/8 first:border-t-0">
                    <span className="text-sm text-brand-black dark:text-ink-50 truncate">{m.merchant}</span>
                    <span className="text-xs text-gray-500 dark:text-ink-50/65 whitespace-nowrap tabular-nums">
                      {fmtUsd(m.totalCents)}
                      <span className="ml-2 text-gray-500 dark:text-ink-50/65">{m.count} txns</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </PageShell>
  );
}

function Stat({
  label, value, sub, tone, tooltip, href, hrefLabel,
}: { label: string; value: string; sub?: string; tone?: "warn"; tooltip?: string; href?: string; hrefLabel?: string }) {
  const valueClass = tone === "warn" ? "text-amber-600" : "text-brand-black dark:text-ink-50";
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm" title={tooltip}>
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold tabular-nums ${valueClass}`}>{value}</p>
      {sub && <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">{sub}</p>}
      {href && (
        <Link href={href} className="inline-block mt-2 text-xs font-semibold text-brand-green hover:underline">
          {hrefLabel ?? "View Clients →"}
        </Link>
      )}
    </div>
  );
}

function HistogramRow({ label, count, total, barClass }: { label: string; count: number; total: number; barClass: string }) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs mb-1">
        <span className="text-gray-600 dark:text-ink-50/80 font-semibold">{label}</span>
        <span className="text-gray-500 dark:text-ink-50/65 tabular-nums">{count} ({pct}%)</span>
      </div>
      <div
        className="h-2 bg-stone-100 dark:bg-ink-750 rounded-full overflow-hidden"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label}: ${count} of ${total}`}
      >
        <div className={`h-full ${barClass} transition-all`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

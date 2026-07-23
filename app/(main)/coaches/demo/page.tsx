import type { Metadata } from "next";
import Link from "next/link";
import Heading from "@/components/ui/Heading";
import { fmtCents as fmt, fmtCentsRound as fmtWhole } from "@/lib/format";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Coach Demo — Live Client View",
  description:
    "See what a financial coach sees inside Compound: a sample client's live budget, goals, session notes, and AI session brief. No signup required.",
  alternates: { canonical: "/coaches/demo" },
  openGraph: { url: `${SITE_URL}/coaches/demo` },
};

export const revalidate = 3600;

/**
 * Public, no-auth product tour. Renders a fully-populated SAMPLE client view
 * that mirrors the real /coach/clients/[id] page — same two-column layout,
 * pre-session brief, stat-card chrome, and sidebar panels — so a prospective
 * pilot coach can evaluate the product before paying.
 *
 * Intentionally self-contained (no shared ClientView / panel imports): the
 * real components are auth'd, async, and DB-backed. This page must render for
 * an anonymous visitor with zero backend dependencies, so the markup mirrors
 * the real components' Tailwind classes by hand. Light-only (marketing zone),
 * so the dark: variants the real components carry are omitted.
 */

// fmt mirrors ClientView's fmt — full currency, 2 decimals (tables, budget,
// trend). fmtWhole is the whole-dollar variant for the headline stat cards —
// the 5-up grid is too narrow for cents at text-2xl, so they'd overflow the
// card. Both come from the shared lib/format.ts helper (a plain pure
// function, not a backend dependency, so it doesn't break this page's
// zero-auth self-containment).

// ── Fixture data ──────────────────────────────────────────────────────────────

const CLIENT = { name: "Jordan Rivera", since: "March 2025" };

const STATS = {
  assetsCents:    4_281_900,
  debtCents:      1_932_400,
  incomeCents:      612_300,
  spentCents:       498_750,
  savingsRatePct:        19,
};

const GOALS = [
  { name: "Emergency fund", emoji: "🛟", currentCents: 920_000, targetCents: 1_200_000, pct: 77, status: "on track" as const, months: 8, monthlyNeeded: 35_000 },
  { name: "Roth IRA 2025",  emoji: "📈", currentCents: 410_000, targetCents:   700_000, pct: 59, status: "on track" as const, months: 6, monthlyNeeded: 48_400 },
  { name: "Disney trip",    emoji: "🏰", currentCents:  60_000, targetCents:   400_000, pct: 15, status: "off track" as const, months: 2, monthlyNeeded: 170_000 },
];

const ACCOUNTS = [
  { name: "Everyday Checking",  subtype: "checking",    balanceCents:   284_300 },
  { name: "High-Yield Savings", subtype: "savings",     balanceCents: 1_390_000 },
  { name: "Brokerage",          subtype: "brokerage",   balanceCents: 2_607_600 },
  { name: "Sapphire Card",      subtype: "credit card", balanceCents:  -132_400 },
  { name: "Auto Loan",          subtype: "auto",        balanceCents:-1_800_000 },
];

const BUDGET_LINES = [
  { category: "Dining out",      budgetedCents:  30_000, spentCents:  52_180 },
  { category: "Groceries",       budgetedCents:  80_000, spentCents:  71_240 },
  { category: "Transportation",  budgetedCents:  45_000, spentCents:  38_900 },
  { category: "Subscriptions",   budgetedCents:  12_000, spentCents:  16_450 },
  { category: "Utilities",       budgetedCents:  28_000, spentCents:  27_300 },
];

const TREND = [
  { label: "Jan", incomeCents: 598_000, expenseCents: 540_200 },
  { label: "Feb", incomeCents: 605_000, expenseCents: 512_900 },
  { label: "Mar", incomeCents: 612_000, expenseCents: 561_400 },
  { label: "Apr", incomeCents: 612_000, expenseCents: 489_300 },
  { label: "May", incomeCents: 640_500, expenseCents: 503_100 },
  { label: "Jun", incomeCents: 612_300, expenseCents: 498_750 },
];
const TREND_MAX = Math.max(...TREND.flatMap((t) => [t.incomeCents, t.expenseCents]));

const TRANSACTIONS = [
  { date: "2026-06-14", name: "Whole Foods Market", category: "Groceries",      amountCents:  8_240 },
  { date: "2026-06-13", name: "Shell",              category: "Transportation", amountCents:  5_110 },
  { date: "2026-06-12", name: "Netflix",            category: "Subscriptions",  amountCents:  1_549 },
  { date: "2026-06-12", name: "Paycheck — Acme Co", category: "Income",         amountCents:-306_150 },
  { date: "2026-06-11", name: "Tartine Bakery",     category: "Dining out",     amountCents:  3_420 },
  { date: "2026-06-10", name: "Transfer → Savings", category: "Transfer",       amountCents: 50_000 },
  { date: "2026-06-09", name: "Costco",             category: "Groceries",      amountCents: 14_980 },
];

// ── Page ───────────────────────────────────────────────────────────────────────

export default function CoachDemoPage() {
  const leftCents = STATS.incomeCents - STATS.spentCents;

  return (
    <main className="bg-stone-50 text-brand-black min-h-screen">
      {/* Sample banner */}
      <div className="bg-brand-green dark:bg-pine-deep text-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <p className="text-sm">
            <span className="font-bold">Sample dashboard.</span>{" "}
            <span className="text-white/85">This is the real coach client view, populated with demo data — no signup needed.</span>
          </p>
          <Link
            href="/coaches/apply"
            className="shrink-0 inline-block px-4 py-2 rounded-lg bg-white text-brand-green text-sm font-bold hover:bg-white/90"
          >
            Apply Now →
          </Link>
        </div>
      </div>

      {/* Mirrors /coach/clients/[id] — 1fr main + 360px sticky sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* ── Left column ───────────────────────────────────────────────── */}
        <div className="min-w-0">
          <SessionBrief />

          <div className="max-w-5xl">
            <span className="text-sm text-brand-green">← All clients</span>

            <header className="mt-6 mb-10 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Read-only client view</p>
                <Heading level={1}>{CLIENT.name}</Heading>
                <p className="text-sm text-gray-500 mt-1">Client since {CLIENT.since}</p>
              </div>
              <button
                type="button"
                disabled
                title="Available in the Live Product"
                className="shrink-0 inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-stone-200 bg-white text-sm font-semibold text-gray-400 cursor-not-allowed"
              >
                Download Snapshot PDF
              </button>
            </header>

            {/* Stat grid — mirrors ClientView */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 mb-10">
              <Stat label="Assets" value={fmtWhole(STATS.assetsCents)} />
              <Stat label="Debt" value={fmtWhole(STATS.debtCents)} />
              <Stat label="Income · Jun" value={fmtWhole(STATS.incomeCents)} />
              <Stat
                label="Spent · Jun"
                value={fmtWhole(STATS.spentCents)}
                sub={`${fmtWhole(leftCents)} left`}
              />
              <Stat
                label="Savings Rate"
                value={`${STATS.savingsRatePct}%`}
                valueClass="text-warning"
                sub="This Month"
              />
            </div>

            {/* Cash-flow trend */}
            <section className="mb-10" aria-label="Six-month cash flow">
              <h2 className="text-sm font-bold text-brand-black mb-3">Cash Flow — Last 6 Months</h2>
              <div className="bg-white rounded-2xl p-6 shadow-sm">
                <div className="flex items-end gap-3" role="img" aria-label="Monthly income versus spending for the last six months">
                  {TREND.map((t) => (
                    <div key={t.label} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                      <div className="flex items-end gap-1 h-28 w-full justify-center">
                        <div className="w-1/3 bg-pine rounded-t" style={{ height: `${Math.max(2, Math.round((t.incomeCents / TREND_MAX) * 100))}%` }} title={`Income ${fmt(t.incomeCents)}`} />
                        <div className="w-1/3 bg-danger/80 rounded-t" style={{ height: `${Math.max(2, Math.round((t.expenseCents / TREND_MAX) * 100))}%` }} title={`Spent ${fmt(t.expenseCents)}`} />
                      </div>
                      <span className="text-[10px] text-gray-400">{t.label}</span>
                    </div>
                  ))}
                </div>
                <div className="flex gap-4 mt-4 text-xs text-gray-500">
                  <span className="flex items-center"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-pine mr-1.5" aria-hidden="true" />Income</span>
                  <span className="flex items-center"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-danger/80 mr-1.5" aria-hidden="true" />Spent</span>
                </div>
              </div>
            </section>

            {/* Budget vs actual */}
            <section className="mb-10" aria-label="Budget versus actual">
              <h2 className="text-sm font-bold text-brand-black mb-3">Budget vs. Actual — June</h2>
              <div className="bg-white rounded-2xl p-6 shadow-sm">
                <ul className="space-y-3">
                  {BUDGET_LINES.map((b) => {
                    const over = b.spentCents > b.budgetedCents;
                    const pct = Math.min(100, Math.round((b.spentCents / b.budgetedCents) * 100));
                    return (
                      <li key={b.category}>
                        <div className="flex items-baseline justify-between text-sm mb-1.5 gap-3">
                          <span className="font-medium text-brand-black truncate">{b.category}</span>
                          <span className={`tabular-nums shrink-0 ${over ? "text-danger font-semibold" : "text-gray-500"}`}>
                            {fmt(b.spentCents)} / {fmt(b.budgetedCents)}
                            {over && <span className="ml-2 text-xs">over</span>}
                          </span>
                        </div>
                        <div className="h-2 bg-stone-100 rounded-full overflow-hidden">
                          <div className={`h-full ${over ? "bg-danger-soft0" : "bg-brand-green"}`} style={{ width: `${pct}%` }} aria-hidden="true" />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>

            {/* Goals — mirrors ClientView goals list */}
            <section className="mb-10" aria-label="Client savings goals">
              <h2 className="text-sm font-bold text-brand-black mb-3">Goals</h2>
              <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
                <ul className="divide-y divide-stone-100">
                  {GOALS.map((g) => {
                    const tone = g.status === "off track" ? "bg-danger-soft0" : "bg-pine";
                    const badge = g.status === "off track" ? "bg-danger-soft text-danger" : "bg-success-soft text-success";
                    return (
                      <li key={g.name} className="px-5 py-4">
                        <div className="flex items-baseline justify-between gap-3 mb-2">
                          <p className="text-sm font-semibold text-brand-black truncate">
                            <span aria-hidden="true" className="mr-1.5">{g.emoji}</span>{g.name}
                          </p>
                          <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${badge}`}>{g.status}</span>
                        </div>
                        <div className="flex items-baseline justify-between text-xs text-gray-500 mb-1.5">
                          <span className="tabular-nums">{fmt(g.currentCents)} / {fmt(g.targetCents)}</span>
                          <span className="tabular-nums">{g.pct}%</span>
                        </div>
                        <div className="h-2 bg-stone-100 rounded-full overflow-hidden">
                          <div className={`h-full ${tone}`} style={{ width: `${g.pct}%` }} aria-hidden="true" />
                        </div>
                        <p className="text-xs text-gray-400 mt-2">
                          {g.months} month{g.months === 1 ? "" : "s"} left · Needs {fmt(g.monthlyNeeded)}/mo to finish
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>

            {/* Accounts — mirrors ClientView */}
            <section className="mb-10">
              <h2 className="text-sm font-bold text-brand-black mb-3">Accounts</h2>
              <div className="bg-white rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="bg-stone-50 text-xs text-gray-500 uppercase tracking-wider">
                    <tr><th className="text-left px-6 py-3">Name</th><th className="text-left px-6 py-3">Type</th><th className="text-right px-6 py-3">Balance</th></tr>
                  </thead>
                  <tbody>
                    {ACCOUNTS.map((a) => (
                      <tr key={a.name} className="border-t border-stone-100">
                        <td className="px-6 py-3 text-brand-black">{a.name}</td>
                        <td className="px-6 py-3 text-gray-500 capitalize">{a.subtype}</td>
                        <td className="px-6 py-3 text-right font-medium tabular-nums">{fmt(a.balanceCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Transactions — mirrors ClientTransactions (filter row + table) */}
            <section>
              <div className="flex flex-wrap items-center gap-3 mb-3">
                <h2 className="text-sm font-bold text-brand-black">Recent Transactions</h2>
                <div className="flex flex-wrap gap-2 sm:ml-auto">
                  <input type="search" disabled placeholder="Search merchant or category…" aria-label="Search transactions"
                    className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs bg-white text-gray-400 min-w-[180px]" />
                  <span className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs bg-white text-gray-500">All months ▾</span>
                  <span className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs bg-white text-gray-500">All categories ▾</span>
                </div>
              </div>
              <div className="bg-white rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="bg-stone-50 text-xs text-gray-500 uppercase tracking-wider">
                    <tr>
                      <th className="text-left px-6 py-3">Date</th>
                      <th className="text-left px-6 py-3">Merchant</th>
                      <th className="text-left px-6 py-3">Category</th>
                      <th className="text-right px-6 py-3">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TRANSACTIONS.map((t, i) => (
                      <tr key={i} className="border-t border-stone-100">
                        <td className="px-6 py-3 text-gray-500">{t.date}</td>
                        <td className="px-6 py-3 text-brand-black">{t.name}</td>
                        <td className="px-6 py-3 text-gray-500">{t.category}</td>
                        <td className="px-6 py-3 text-right font-medium tabular-nums">{fmt(t.amountCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>

        {/* ── Sidebar — mirrors the real coach working panels ───────────── */}
        <aside className="lg:sticky lg:top-20 self-start space-y-4">
          {/* Action items */}
          <Panel title="Action Items" badge="2 Open" action="+ Add" helper="Visible to the client in their Compound dashboard.">
            <ul className="space-y-2">
              <ActionItem label="Set Up Auto-Transfer to Savings" done />
              <ActionItem label="Cap dining-out at $300 for July" due="Due in 3d" dueTone="soon" />
              <ActionItem label="Cancel One Unused Subscription" due="Jul 5" dueTone="later" />
            </ul>
          </Panel>

          {/* Goal proposals */}
          <Panel title="Goal Proposals" badge="1 Open" badgeTone="amber" action="Propose">
            <ul className="space-y-2">
              <li className="py-2 border-t border-stone-100 first:border-t-0">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm font-semibold text-brand-black truncate">🛡️ Build 3-month buffer</p>
                  <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-warning-soft text-warning">proposed</span>
                </div>
                <p className="text-xs text-gray-500 mt-1">$1,800/mo · awaiting client</p>
              </li>
            </ul>
          </Panel>

          {/* Meeting cadence */}
          <Panel title="Meeting Cadence" helper="We email you the pre-session brief 24h before the next session.">
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Cadence</span>
                <span className="font-semibold text-brand-black">Every other week</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Next session</span>
                <span className="font-semibold text-brand-black">Jun 20, 10:00 AM</span>
              </div>
            </div>
          </Panel>

          {/* Messages */}
          <Panel title="Messages">
            <div className="space-y-2">
              <div className="flex justify-start">
                <div className="bg-stone-100 rounded-2xl rounded-bl-sm px-3 py-2 text-sm text-brand-black max-w-[85%]">
                  Got the raise — where should the extra go?
                  <span className="block text-[10px] text-gray-400 mt-1">Jordan · 9:42 AM</span>
                </div>
              </div>
              <div className="flex justify-end">
                <div className="bg-brand-green dark:bg-pine-deep text-white rounded-2xl rounded-br-sm px-3 py-2 text-sm max-w-[85%]">
                  Let&apos;s split it: buffer + Roth. Details in your action items 👍
                  <span className="block text-[10px] text-white/70 mt-1">You · 9:48 AM</span>
                </div>
              </div>
              <div className="pt-1">
                <span className="block w-full rounded-lg border border-stone-200 px-3 py-2 text-sm text-gray-400 bg-white">Write a message…</span>
              </div>
            </div>
          </Panel>

          {/* Session notes */}
          <Panel title="Session Notes" action="Edit" helper="Coach-private · encrypted">
            <ul className="space-y-3">
              <li className="text-sm">
                <p className="text-xs font-semibold text-gray-500 mb-1">Jun 6, 2026</p>
                <p className="text-gray-700 line-clamp-3 whitespace-pre-wrap">
                  Jordan got a raise in May — great moment to lock in the higher savings rate before lifestyle creep. Motivated by the Disney trip; tie the buffer goal to that.
                </p>
              </li>
            </ul>
          </Panel>

          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-brand-green underline">Open full notes →</span>
            <button type="button" disabled title="Available in the Live Product"
              className="px-3 py-1.5 rounded-lg border border-stone-200 bg-white text-gray-400 font-semibold cursor-not-allowed">
              Export Compliance PDF
            </button>
          </div>
        </aside>
      </div>

      {/* Bottom CTA */}
      <section className="bg-gradient-deep-evergreen text-paper">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-16 text-center">
          <h2 className="text-3xl font-bold mb-4">Like What You See? Bring Your Own Clients.</h2>
          <p className="text-white/90 mb-8 leading-relaxed">
            Every client gets a view exactly like this — live, read-only, updated throughout the day.
            Apply free — 34-day trial once approved; card required, no charge until it ends.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link href="/coaches/apply" className="px-8 py-4 rounded-xl bg-white text-brand-green font-bold text-sm hover:bg-white/90">
              Apply as a Coach
            </Link>
            <Link href="/for-coaches" className="px-8 py-4 rounded-xl border-2 border-white/30 font-bold text-sm hover:bg-white/10">
              Back to overview
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}

// ── Pieces that mirror the real components ──────────────────────────────────────

function Stat({ label, value, sub, valueClass }: { label: string; value: string; sub?: string; valueClass?: string }) {
  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold tabular-nums ${valueClass ?? "text-brand-black"}`}>{value}</p>
      {sub && <p className="text-xs text-gray-400 mt-1 tabular-nums">{sub}</p>}
    </div>
  );
}

/** Mirrors the sidebar panel chrome (ActionItemsPanel / SessionNotesPanel). */
function Panel({
  title, badge, badgeTone = "green", action, helper, children,
}: {
  title: string;
  badge?: string;
  badgeTone?: "green" | "amber";
  action?: string;
  helper?: string;
  children: React.ReactNode;
}) {
  const badgeCls = badgeTone === "amber" ? "bg-warning-soft text-warning" : "bg-brand-green/15 text-brand-green";
  return (
    <section className="bg-white rounded-2xl p-5 shadow-sm">
      <header className="flex items-baseline justify-between mb-1">
        <h2 className="text-sm font-bold text-brand-black">
          {title}
          {badge && <span className={`ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${badgeCls}`}>{badge}</span>}
        </h2>
        {action && <span className="text-xs font-semibold text-brand-green">{action}</span>}
      </header>
      {helper && <p className="text-xs text-gray-500 mb-4">{helper}</p>}
      {!helper && <div className="mb-2" />}
      {children}
    </section>
  );
}

function ActionItem({ label, done, due, dueTone }: { label: string; done?: boolean; due?: string; dueTone?: "soon" | "later" }) {
  return (
    <li className="flex items-start gap-2 py-2 border-t border-stone-100 first:border-t-0">
      <span className={`mt-0.5 flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center ${done ? "bg-brand-green border-brand-green text-white" : "border-stone-300"}`}>
        {done && <span aria-hidden="true" className="text-xs leading-none">✓</span>}
      </span>
      <div className="flex-1 min-w-0">
        <p className={`text-sm ${done ? "line-through text-gray-400" : "text-brand-black"}`}>{label}</p>
        {!done && due && (
          <p className={`text-xs mt-1 ${dueTone === "soon" ? "text-warning font-semibold" : "text-gray-400"}`}>{due}</p>
        )}
      </div>
    </li>
  );
}

/** Mirrors SessionBriefCard (expanded state). */
function SessionBrief() {
  return (
    <section className="bg-white rounded-2xl border border-stone-200/70 shadow-sm mb-4 overflow-hidden">
      <header className="flex items-center justify-between p-4 sm:px-5 sm:py-4 border-b border-stone-100">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-brand-black flex items-center gap-2">
            <span aria-hidden="true">📋</span> Pre-session brief
          </h2>
          <p className="text-xs text-gray-500 mt-0.5">AI-generated from your session notes — review full notes before each session</p>
        </div>
        <span className="text-xs font-semibold text-brand-green px-2">Refresh</span>
      </header>
      <div className="p-4 sm:px-5 sm:py-5">
        <div className="space-y-4">
          <p className="text-sm text-brand-black leading-relaxed">
            <strong>Insight:</strong> Jordan&apos;s savings rate dipped to 19% (from 24%) — dining out is over budget and
            subscriptions crept up. The emergency fund is on pace, but the Disney goal is at risk.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-stone-50 rounded-lg p-3">
              <p className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Last session</p>
              <p className="text-base font-bold text-brand-black tabular-nums">8d ago</p>
            </div>
            <div className="bg-stone-50 rounded-lg p-3">
              <p className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Health score</p>
              <p className="text-base font-bold text-brand-black tabular-nums">72</p>
              <p className="text-[10px] text-gray-400 mt-0.5">-5 vs prior</p>
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Conversation starters</p>
            <ol className="space-y-1.5 list-decimal list-inside">
              <li className="text-sm text-gray-700">Revisit the dining-out category — what changed this month?</li>
              <li className="text-sm text-gray-700">Pause one streaming service to fund the Disney goal.</li>
            </ol>
          </div>
          <p className="text-[11px] text-gray-400 border-t border-stone-100 pt-3">
            AI-generated summary — may omit important context. Review your full session notes before each session.
          </p>
        </div>
      </div>
    </section>
  );
}

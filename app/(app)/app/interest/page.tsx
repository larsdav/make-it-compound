import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ensureSystemCategories } from "@/lib/categories/system";

export const metadata: Metadata = {
  title: "Interest paid",
  robots: { index: false, follow: false },
};

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  }).format(cents / 100);
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export default async function InterestPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const { interestId } = await ensureSystemCategories(user.id, env);

  const now = new Date();
  const thisYear = now.getUTCFullYear();
  const yearStart = `${thisYear}-01-01`;
  const yearEnd   = `${thisYear}-12-31`;
  // Trailing 13 months (for the monthly chart + YoY hint).
  const trailingStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1))
    .toISOString().slice(0, 10);
  const lastYear = thisYear - 1;
  const lastYearStart = `${lastYear}-01-01`;
  const lastYearEnd   = `${lastYear}-12-31`;

  const [ytdRow, lastYearRow, monthlyRes, txnsRes] = await Promise.all([
    env.DB_LEDGER.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE user_id = ? AND category_id = ? AND date >= ? AND date <= ?`,
    ).bind(user.id, interestId, yearStart, yearEnd).first<{ total: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE user_id = ? AND category_id = ? AND date >= ? AND date <= ?`,
    ).bind(user.id, interestId, lastYearStart, lastYearEnd).first<{ total: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT substr(date, 1, 7) AS ym, SUM(amount_cents) AS total
       FROM transactions
       WHERE user_id = ? AND category_id = ? AND date >= ?
       GROUP BY ym ORDER BY ym ASC`,
    ).bind(user.id, interestId, trailingStart).all<{ ym: string; total: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT t.date, t.merchant_name, t.name, t.amount_cents, a.name AS account_name, a.institution_name
       FROM transactions t
       LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.category_id = ?
       ORDER BY t.date DESC LIMIT 50`,
    ).bind(user.id, interestId).all<{
      date: string; merchant_name: string | null; name: string; amount_cents: number;
      account_name: string | null; institution_name: string | null;
    }>(),
  ]);

  const ytdCents      = ytdRow?.total ?? 0;
  const lastYearCents = lastYearRow?.total ?? 0;
  const monthly       = monthlyRes.results ?? [];
  const txns          = txnsRes.results ?? [];

  const monthsElapsed = now.getUTCMonth() + 1;
  const projectedYearCents = monthsElapsed > 0 ? Math.round((ytdCents / monthsElapsed) * 12) : ytdCents;

  // What that money could have been at 7% average return over 10 years
  const yearsCompounded = 10;
  const annualReturn    = 0.07;
  const oppCostCents    = Math.round(projectedYearCents * Math.pow(1 + annualReturn, yearsCompounded));

  const maxMonth = Math.max(1, ...monthly.map((m) => m.total));
  const hasData = ytdCents > 0 || monthly.length > 0;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-rose-600 uppercase tracking-widest mb-1">Debt cost</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Interest paid in {thisYear}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Every interest charge across your credit cards and loans, pulled directly from your bank feeds.
        </p>
      </div>

      {!hasData ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-8 text-center">
          <p className="text-slate-400 text-sm mb-1">No interest charges detected yet.</p>
          <p className="text-xs text-slate-400">
            We watch for &ldquo;INTEREST CHARGE&rdquo; and &ldquo;FINANCE CHG&rdquo; line items on your credit and loan accounts.
            Either you don&apos;t carry interest-bearing balances (nice work) or no charges have posted this year yet.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-rose-50 dark:bg-rose-950/30 rounded-2xl p-5">
              <p className="text-xs font-bold text-rose-600 uppercase tracking-wider mb-1">{thisYear} year-to-date</p>
              <p className="text-2xl font-bold text-rose-700 dark:text-rose-300">{fmt(ytdCents)}</p>
              {lastYearCents > 0 && (
                <p className="text-xs text-rose-600/70 mt-1">vs {fmt(lastYearCents)} in {lastYear}</p>
              )}
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Projected full year</p>
              <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(projectedYearCents)}</p>
              <p className="text-xs text-slate-400 mt-1">at current monthly pace</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Opportunity cost</p>
              <p className="text-2xl font-bold text-brand-green">{fmt(oppCostCents)}</p>
              <p className="text-xs text-slate-400 mt-1">if invested 10yr @ 7%</p>
            </div>
          </div>

          {/* Monthly bar chart */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5">
            <h2 className="text-sm font-bold text-brand-black dark:text-white mb-4">Last 13 months</h2>
            <div className="flex items-end gap-1.5 h-32">
              {monthly.length === 0 ? (
                <p className="text-xs text-slate-400 italic">No data yet for this window.</p>
              ) : monthly.map((m) => (
                <div key={m.ym} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                  <div
                    className="w-full bg-rose-400/80 rounded-t-sm hover:bg-rose-500 transition-colors"
                    style={{ height: `${Math.max(2, (m.total / maxMonth) * 100)}%` }}
                    title={`${monthLabel(m.ym)}: ${fmt(m.total)}`}
                  />
                  <span className="text-[10px] text-slate-400 truncate w-full text-center">{m.ym.slice(5)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Recent charges */}
          {txns.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-white px-5 py-4 border-b border-stone-100 dark:border-gray-800">
                Recent interest charges
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {txns.slice(0, 12).map((t, i) => (
                  <div key={`${t.date}-${i}`} className="flex items-center gap-3 px-5 py-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-brand-black dark:text-white truncate">
                        {t.merchant_name ?? t.name}
                      </p>
                      <p className="text-xs text-slate-400 truncate">
                        {t.institution_name ? `${t.institution_name} · ` : ""}{t.account_name ?? "Account"} · {t.date}
                      </p>
                    </div>
                    <span className="text-sm font-semibold text-rose-600 shrink-0">{fmt(t.amount_cents)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <div className="bg-brand-cream/50 dark:bg-gray-900/50 border border-stone-200 dark:border-gray-800 rounded-2xl p-5">
        <h3 className="text-sm font-bold text-brand-black dark:text-white mb-2">Don&apos;t double-count card payments</h3>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          When you pay a credit card from checking, Compound treats the transfer as a transfer — not new spending —
          so the original purchases you made on that card stay categorized correctly without being counted twice.
          Only the interest portion shows up here.
        </p>
      </div>
    </div>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ensureSystemCategories } from "@/lib/categories/system";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export const metadata: Metadata = {
  title: "Interest paid",
  robots: { index: false, follow: false },
};

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  }).format(cents / 100);
}

function fmtCents(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

// Map account.subtype → tax-deductibility bucket.
// Mortgage interest is deductible on Schedule A; student loan interest is an
// above-the-line adjustment (up to $2,500). CC + auto + everything else is
// personal interest and non-deductible.
type InterestKind = "mortgage" | "student" | "credit_card" | "auto" | "other";
function classifySubtype(type: string | null, subtype: string | null): InterestKind {
  if (subtype === "mortgage" || subtype === "home equity") return "mortgage";
  if (subtype === "student") return "student";
  if (subtype === "credit card" || type === "credit") return "credit_card";
  if (subtype === "auto") return "auto";
  return "other";
}

const KIND_META: Record<InterestKind, { label: string; tone: string; deductible: string | null }> = {
  mortgage:    { label: "Mortgage",       tone: "text-indigo-700 dark:text-indigo-300", deductible: "Deductible on Schedule A (1098 Box 1)" },
  student:     { label: "Student loans",  tone: "text-sky-700 dark:text-sky-300",       deductible: "Above-the-line, up to $2,500/yr (1098-E)" },
  credit_card: { label: "Credit cards",   tone: "text-rose-700 dark:text-rose-300",     deductible: null },
  auto:        { label: "Auto loans",     tone: "text-amber-700 dark:text-amber-300",   deductible: null },
  other:       { label: "Other interest", tone: "text-slate-700 dark:text-slate-300",   deductible: null },
};

export default async function InterestPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const { interestId } = await ensureSystemCategories(user.id, env);

  const now = new Date();
  const thisYear = now.getUTCFullYear();
  const yearStart = `${thisYear}-01-01`;
  const yearEnd   = `${thisYear}-12-31`;
  const trailingStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1))
    .toISOString().slice(0, 10);
  const lastYear = thisYear - 1;
  const lastYearStart = `${lastYear}-01-01`;
  const lastYearEnd   = `${lastYear}-12-31`;

  const scope = await getHouseholdReadScope(user.id, env);
  const sc1 = householdScopeSql(scope, "user_id");
  const sc2 = householdScopeSql(scope, "user_id");
  const sc3 = householdScopeSql(scope, "user_id");
  const sc4 = householdScopeSql(scope, "user_id");
  const sc5 = householdScopeSql(scope, "user_id");

  const [ytdRow, lastYearRow, monthlyRes, txnsRes, perAccountRes] = await Promise.all([
    env.DB_LEDGER.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc1.whereClause} AND category_id = ? AND date >= ? AND date <= ?`,
    ).bind(...sc1.binds, interestId, yearStart, yearEnd).first<{ total: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc2.whereClause} AND category_id = ? AND date >= ? AND date <= ?`,
    ).bind(...sc2.binds, interestId, lastYearStart, lastYearEnd).first<{ total: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT substr(date, 1, 7) AS ym, SUM(amount_cents) AS total
       FROM transactions
       WHERE ${sc3.whereClause} AND category_id = ? AND date >= ?
       GROUP BY ym ORDER BY ym ASC`,
    ).bind(...sc3.binds, interestId, trailingStart).all<{ ym: string; total: number }>(),
    env.DB_LEDGER.prepare(
      `SELECT date, merchant_name, name, amount_cents, account_id
       FROM transactions
       WHERE ${sc4.whereClause} AND category_id = ?
       ORDER BY date DESC LIMIT 50`,
    ).bind(...sc4.binds, interestId).all<{
      date: string; merchant_name: string | null; name: string;
      amount_cents: number; account_id: string | null;
    }>(),
    // Per-account YTD totals — drives the breakdown card.
    env.DB_LEDGER.prepare(
      `SELECT account_id, SUM(amount_cents) AS total
       FROM transactions
       WHERE ${sc5.whereClause} AND category_id = ? AND date >= ? AND date <= ?
       GROUP BY account_id`,
    ).bind(...sc5.binds, interestId, yearStart, yearEnd).all<{ account_id: string | null; total: number }>(),
  ]);

  const ytdCents      = ytdRow?.total ?? 0;
  const lastYearCents = lastYearRow?.total ?? 0;
  const monthly       = monthlyRes.results ?? [];
  const rawTxns       = txnsRes.results ?? [];
  const perAccount    = perAccountRes.results ?? [];

  const accountIds = Array.from(new Set([
    ...rawTxns.map(t => t.account_id),
    ...perAccount.map(p => p.account_id),
  ].filter(Boolean) as string[]));

  // Account metadata (cross-DB; can't JOIN) — name, institution, type, subtype.
  // Pull APR from `debts` for any account linked to a tracked debt.
  const accountMap = new Map<string, {
    name: string; institution_name: string | null;
    type: string | null; subtype: string | null;
    apr_basis_points: number | null;
  }>();
  if (accountIds.length > 0) {
    const placeholders = accountIds.map(() => "?").join(", ");
    const acctSc = householdScopeSql(scope, "a.user_id");
    const { results: acctRows } = await env.DB_CORE
      .prepare(
        `SELECT a.id, a.name, a.institution_name, a.type, a.subtype,
                d.apr_basis_points
           FROM accounts a
           LEFT JOIN debts d ON d.account_id = a.id
          WHERE a.id IN (${placeholders}) AND ${acctSc.whereClause}`,
      )
      .bind(...accountIds, ...acctSc.binds)
      .all<{
        id: string; name: string; institution_name: string | null;
        type: string | null; subtype: string | null;
        apr_basis_points: number | null;
      }>();
    for (const a of acctRows ?? []) {
      accountMap.set(a.id, {
        name: a.name, institution_name: a.institution_name,
        type: a.type, subtype: a.subtype,
        apr_basis_points: a.apr_basis_points,
      });
    }
  }

  const txns = rawTxns.map(t => {
    const meta = t.account_id ? accountMap.get(t.account_id) : undefined;
    return {
      ...t,
      account_name:     meta?.name ?? null,
      institution_name: meta?.institution_name ?? null,
    };
  });

  // Per-account totals enriched with metadata + kind, sorted by spend.
  const perAccountEnriched = perAccount
    .map((p) => {
      const meta = p.account_id ? accountMap.get(p.account_id) : undefined;
      return {
        accountId:  p.account_id,
        name:       meta?.name ?? "Unlinked",
        institution: meta?.institution_name ?? null,
        kind:       classifySubtype(meta?.type ?? null, meta?.subtype ?? null),
        cents:      p.total,
        aprBps:     meta?.apr_basis_points ?? null,
      };
    })
    .sort((a, b) => b.cents - a.cents);

  // Per-kind rollup for the deductibility callout.
  const byKind: Record<InterestKind, number> = {
    mortgage: 0, student: 0, credit_card: 0, auto: 0, other: 0,
  };
  for (const p of perAccountEnriched) byKind[p.kind] += p.cents;

  const topAccount = perAccountEnriched[0];

  const monthsElapsed = now.getUTCMonth() + 1;
  const projectedYearCents = monthsElapsed > 0 ? Math.round((ytdCents / monthsElapsed) * 12) : ytdCents;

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

          {/* Biggest culprit callout */}
          {topAccount && perAccountEnriched.length > 1 && (
            <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 rounded-2xl p-5">
              <p className="text-xs font-bold text-amber-700 dark:text-amber-300 uppercase tracking-wider mb-1">Biggest interest source</p>
              <p className="text-sm text-brand-black dark:text-white">
                <span className="font-semibold">{topAccount.name}</span>
                {topAccount.institution ? <span className="text-slate-500 dark:text-slate-400"> · {topAccount.institution}</span> : null}
                {" "}is generating <span className="font-bold">{fmt(topAccount.cents)}</span> of your {thisYear} interest
                {topAccount.aprBps ? ` at ${(topAccount.aprBps / 100).toFixed(2)}% APR` : ""}.
              </p>
            </div>
          )}

          {/* Per-account breakdown */}
          {perAccountEnriched.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-white px-5 py-4 border-b border-stone-100 dark:border-gray-800">
                By account ({thisYear})
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {perAccountEnriched.map((p) => {
                  const meta = KIND_META[p.kind];
                  const pctOfTotal = ytdCents > 0 ? (p.cents / ytdCents) * 100 : 0;
                  return (
                    <div key={p.accountId ?? p.name} className="px-5 py-3">
                      <div className="flex items-center gap-3 mb-1.5">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-brand-black dark:text-white truncate">
                            {p.name}
                            {p.institution ? <span className="text-slate-500 dark:text-slate-400 font-normal"> · {p.institution}</span> : null}
                          </p>
                          <p className={`text-xs font-medium ${meta.tone}`}>
                            {meta.label}
                            {p.aprBps ? ` · ${(p.aprBps / 100).toFixed(2)}% APR` : ""}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-sm font-semibold text-rose-600">{fmt(p.cents)}</p>
                          <p className="text-[10px] text-slate-400">{pctOfTotal.toFixed(0)}% of total</p>
                        </div>
                      </div>
                      <div className="h-1 bg-stone-100 dark:bg-gray-800 rounded-full overflow-hidden">
                        <div className="h-full bg-rose-400" style={{ width: `${Math.min(100, pctOfTotal)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Deductibility callout — feeds users back into /app/taxes */}
          {(byKind.mortgage > 0 || byKind.student > 0) && (
            <div className="bg-brand-cream/50 dark:bg-gray-900/50 border border-stone-200 dark:border-gray-800 rounded-2xl p-5">
              <h3 className="text-sm font-bold text-brand-black dark:text-white mb-2">
                Some of this is tax-deductible
              </h3>
              <ul className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 mb-3">
                {byKind.mortgage > 0 && (
                  <li>
                    <span className="font-semibold text-brand-black dark:text-white">{fmt(byKind.mortgage)}</span> mortgage interest —
                    deductible on Schedule A. Use the exact amount from your lender&apos;s <b>1098 Box 1</b> (this estimate
                    can drift from the official figure).
                  </li>
                )}
                {byKind.student > 0 && (
                  <li>
                    <span className="font-semibold text-brand-black dark:text-white">{fmt(byKind.student)}</span> student loan interest —
                    above-the-line adjustment, capped at <b>$2,500/yr</b>. Use your servicer&apos;s <b>1098-E</b> number.
                  </li>
                )}
              </ul>
              <Link href="/app/taxes" className="text-xs font-semibold text-brand-green hover:underline">
                Enter your 1098 amounts on Tax Summary →
              </Link>
            </div>
          )}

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
                    <span className="text-sm font-semibold text-rose-600 shrink-0">{fmtCents(t.amount_cents)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Action CTA — turn awareness into action */}
          <div className="bg-brand-green/5 dark:bg-brand-green/10 border border-brand-green/20 rounded-2xl p-5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-bold text-brand-black dark:text-white">Build a plan to eliminate this</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Run avalanche or snowball payoff scenarios against your tracked debts.
              </p>
            </div>
            <Link
              href="/app/goals"
              className="shrink-0 inline-flex items-center gap-1 bg-brand-green text-white text-xs font-bold px-4 py-2 rounded-xl hover:bg-brand-green/90"
            >
              Open payoff plan →
            </Link>
          </div>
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

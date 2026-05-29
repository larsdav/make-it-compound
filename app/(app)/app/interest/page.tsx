import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ensureSystemCategories } from "@/lib/categories/system";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getTaxInputs } from "@/lib/tax/inputs";
import { Inline1098Form, ManualAprForm, PayoffSlider } from "./InterestClient";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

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

// debts.type uses different vocabulary than account.subtype — translate so
// the inline "Set APR" form creates a debt row of the right kind.
function kindToDebtType(k: InterestKind): string {
  switch (k) {
    case "mortgage":    return "mortgage";
    case "student":     return "student_loan";
    case "credit_card": return "credit_card";
    case "auto":        return "auto";
    default:            return "other";
  }
}

const KIND_META: Record<InterestKind, { label: string; tone: string; barColor: string; deductible: string | null }> = {
  mortgage:    { label: "Mortgage",       tone: "text-indigo-700 dark:text-indigo-300", barColor: "bg-indigo-400", deductible: "Deductible on Schedule A (1098 Box 1)" },
  student:     { label: "Student loans",  tone: "text-sky-700 dark:text-sky-300",       barColor: "bg-sky-400",     deductible: "Above-the-line, up to $2,500/yr (1098-E)" },
  credit_card: { label: "Credit cards",   tone: "text-rose-700 dark:text-rose-300",     barColor: "bg-rose-400",    deductible: null },
  auto:        { label: "Auto loans",     tone: "text-amber-700 dark:text-amber-300",   barColor: "bg-amber-400",   deductible: null },
  other:       { label: "Other interest", tone: "text-slate-700 dark:text-slate-300",   barColor: "bg-slate-400",   deductible: null },
};

// Static thresholds (no live rate feed). Refi only pays for itself well above
// the prevailing mortgage rate; balance-transfer cards top out around 22% on
// the back end so anything above that wants a 0% intro card.
const REFI_THRESHOLD_BPS = 700;   // 7.00% mortgage
const BT_THRESHOLD_BPS   = 2200;  // 22.00% credit card

export default async function InterestPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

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
  const thisMonth = `${thisYear}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const lastMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastMonth = `${lastMonthDate.getUTCFullYear()}-${String(lastMonthDate.getUTCMonth() + 1).padStart(2, "0")}`;

  const scope = await getHouseholdReadScope(user.id, env);
  const sc1 = householdScopeSql(scope, "user_id");
  const sc2 = householdScopeSql(scope, "user_id");
  const sc3 = householdScopeSql(scope, "user_id");
  const sc4 = householdScopeSql(scope, "user_id");
  const sc5 = householdScopeSql(scope, "user_id");
  const sc6 = householdScopeSql(scope, "user_id");
  const sc7 = householdScopeSql(scope, "user_id");

  // Profile aggregate (household income + earliest join date) and tax inputs
  // are both independent of the ledger queries — fold into the parallel
  // block so they don't extend TTFB.
  const idsPh = scope.userIds.map(() => "?").join(",");

  const [ytdRow, lastYearRow, monthlyRes, txnsRes, perAccountRes, lifetimeRow, perKindMonthlyRes, profileAgg, taxInputs] = await Promise.all([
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
    // Lifetime — every interest charge ever recorded. Combined with profile
    // created_at this becomes the "since you joined Compound" number.
    env.DB_LEDGER.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc6.whereClause} AND category_id = ?`,
    ).bind(...sc6.binds, interestId).first<{ total: number }>(),
    // Per-(kind, month) totals — drives the stacked monthly bars. We compute
    // kind in app code (cross-DB) so the SQL just groups by month + account.
    env.DB_LEDGER.prepare(
      `SELECT substr(date, 1, 7) AS ym, account_id, SUM(amount_cents) AS total
       FROM transactions
       WHERE ${sc7.whereClause} AND category_id = ? AND date >= ?
       GROUP BY ym, account_id`,
    ).bind(...sc7.binds, interestId, trailingStart).all<{ ym: string; account_id: string | null; total: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT COALESCE(SUM(monthly_income_cents), 0) AS income,
                MIN(created_at) AS joined
         FROM profiles WHERE id IN (${idsPh})`,
      )
      .bind(...scope.userIds)
      .first<{ income: number; joined: string | null }>(),
    getTaxInputs(user.id, thisYear, env),
  ]);

  const ytdCents       = ytdRow?.total ?? 0;
  const lastYearCents  = lastYearRow?.total ?? 0;
  const monthly        = monthlyRes.results ?? [];
  const rawTxns        = txnsRes.results ?? [];
  const perAccount     = perAccountRes.results ?? [];
  const lifetimeCents  = lifetimeRow?.total ?? 0;
  const perKindMonthly = perKindMonthlyRes.results ?? [];

  const accountIds = Array.from(new Set([
    ...rawTxns.map(t => t.account_id),
    ...perAccount.map(p => p.account_id),
    ...perKindMonthly.map(p => p.account_id),
  ].filter(Boolean) as string[]));

  // Account metadata (cross-DB; can't JOIN) — name, institution, type, subtype.
  // Pull APR + the existing debts.id for any account linked to a tracked debt.
  // current_balance_cents drives the effective-APR back-calc + the payoff
  // slider. We also fetch profile.created_at for the "since you joined" line.
  const accountMap = new Map<string, {
    name: string; institution_name: string | null;
    type: string | null; subtype: string | null;
    balance_cents: number;
    apr_basis_points: number | null;
    debt_id: string | null;
  }>();
  if (accountIds.length > 0) {
    const placeholders = accountIds.map(() => "?").join(", ");
    const acctSc = householdScopeSql(scope, "a.user_id");
    const { results: acctRows } = await env.DB_CORE
      .prepare(
        `SELECT a.id, a.name, a.institution_name, a.type, a.subtype, a.current_balance_cents,
                d.id AS debt_id, d.apr_basis_points
           FROM accounts a
           LEFT JOIN debts d ON d.account_id = a.id
          WHERE a.id IN (${placeholders}) AND ${acctSc.whereClause}`,
      )
      .bind(...accountIds, ...acctSc.binds)
      .all<{
        id: string; name: string; institution_name: string | null;
        type: string | null; subtype: string | null;
        current_balance_cents: number;
        debt_id: string | null;
        apr_basis_points: number | null;
      }>();
    for (const a of acctRows ?? []) {
      accountMap.set(a.id, {
        name: a.name, institution_name: a.institution_name,
        type: a.type, subtype: a.subtype,
        balance_cents: a.current_balance_cents,
        // apr_basis_points has DEFAULT 0 — treat 0 as "not set".
        apr_basis_points: a.apr_basis_points && a.apr_basis_points > 0 ? a.apr_basis_points : null,
        debt_id: a.debt_id ?? null,
      });
    }
  }

  const householdMonthlyIncomeCents = profileAgg?.income ?? 0;
  const joinedAt = profileAgg?.joined ?? null;

  const txns = rawTxns.map(t => {
    const meta = t.account_id ? accountMap.get(t.account_id) : undefined;
    return {
      ...t,
      account_name:     meta?.name ?? null,
      institution_name: meta?.institution_name ?? null,
    };
  });

  // Per-account totals enriched with metadata + kind. We compute effective
  // APR if the user hasn't set one explicitly: (annualized_interest /
  // current_balance). Imperfect because balance moves through the year — we
  // flag it as "est." in the UI so users know it's a back-calc.
  const perAccountEnriched = perAccount
    .map((p) => {
      const meta = p.account_id ? accountMap.get(p.account_id) : undefined;
      const kind = classifySubtype(meta?.type ?? null, meta?.subtype ?? null);
      const monthsElapsedLocal = now.getUTCMonth() + 1;
      const annualizedCents = monthsElapsedLocal > 0
        ? (p.total / monthsElapsedLocal) * 12 : p.total;
      const balance = Math.abs(meta?.balance_cents ?? 0);
      const explicitBps = meta?.apr_basis_points ?? null;
      const effectiveBps = !explicitBps && balance > 0
        ? Math.round((annualizedCents / balance) * 10000)
        : null;
      return {
        accountId:  p.account_id,
        name:       meta?.name ?? "Unlinked",
        institution: meta?.institution_name ?? null,
        kind,
        cents:      p.total,
        annualizedCents,
        balanceCents: balance,
        aprBps:     explicitBps,
        effectiveAprBps: effectiveBps,
        debtId:     meta?.debt_id ?? null,
      };
    });

  // ── Rank #1: by dollars (where the actual interest is going)
  const perAccountByDollars = [...perAccountEnriched].sort((a, b) => b.cents - a.cents);
  // ── Rank #2: by APR (avalanche-method recommendation). We rank by the
  // explicit-or-effective rate so accounts with no tracked APR but high
  // back-calced burn still surface.
  const perAccountByApr = [...perAccountEnriched]
    .filter((p) => (p.aprBps ?? p.effectiveAprBps ?? 0) > 0 && p.balanceCents > 0)
    .sort((a, b) => (b.aprBps ?? b.effectiveAprBps ?? 0) - (a.aprBps ?? a.effectiveAprBps ?? 0));

  // Per-kind rollup for the deductibility callout.
  const byKind: Record<InterestKind, number> = {
    mortgage: 0, student: 0, credit_card: 0, auto: 0, other: 0,
  };
  for (const p of perAccountEnriched) byKind[p.kind] += p.cents;

  // Per-(month, kind) grid for the stacked monthly bars. We re-walk
  // perKindMonthly and use accountMap to classify each row.
  const stackedByMonth = new Map<string, Record<InterestKind, number>>();
  for (const m of monthly) {
    stackedByMonth.set(m.ym, { mortgage: 0, student: 0, credit_card: 0, auto: 0, other: 0 });
  }
  for (const row of perKindMonthly) {
    const bucket = stackedByMonth.get(row.ym);
    if (!bucket) continue;
    const meta = row.account_id ? accountMap.get(row.account_id) : undefined;
    const kind = classifySubtype(meta?.type ?? null, meta?.subtype ?? null);
    bucket[kind] += row.total;
  }

  const topAccount = perAccountByDollars[0];
  const monthsElapsed = now.getUTCMonth() + 1;
  const projectedYearCents = monthsElapsed > 0 ? Math.round((ytdCents / monthsElapsed) * 12) : ytdCents;

  // MoM delta — current month vs prior month from the trailing series.
  const thisMonthCents = monthly.find((m) => m.ym === thisMonth)?.total ?? 0;
  const lastMonthCents = monthly.find((m) => m.ym === lastMonth)?.total ?? 0;
  const momDelta       = thisMonthCents - lastMonthCents;
  const momPct         = lastMonthCents > 0 ? (momDelta / lastMonthCents) * 100 : 0;

  // Interest as a share of take-home — projected annual interest over annual
  // household income. Reads from profiles.monthly_income_cents (declared
  // figure, not Plaid-derived). Shown only when an income is on file.
  const annualIncomeCents = householdMonthlyIncomeCents * 12;
  const interestIncomePct = annualIncomeCents > 0
    ? (projectedYearCents / annualIncomeCents) * 100 : 0;

  const yearsCompounded = 10;
  const annualReturn    = 0.07;
  const oppCostCents    = Math.round(projectedYearCents * Math.pow(1 + annualReturn, yearsCompounded));

  const maxMonth = Math.max(1, ...monthly.map((m) => m.total));
  const hasData = ytdCents > 0 || monthly.length > 0;

  // Refi / balance-transfer surfaces — high-rate accounts the user is paying
  // real interest on. We use APR (explicit OR effective) so users without
  // tracked debts still get prompted.
  const refiCandidates = perAccountEnriched.filter((p) => {
    if (p.cents === 0) return false;
    const bps = p.aprBps ?? p.effectiveAprBps ?? 0;
    return p.kind === "mortgage" && bps >= REFI_THRESHOLD_BPS;
  });
  const balanceTransferCandidates = perAccountEnriched.filter((p) => {
    if (p.cents === 0) return false;
    const bps = p.aprBps ?? p.effectiveAprBps ?? 0;
    return p.kind === "credit_card" && bps >= BT_THRESHOLD_BPS;
  });

  // Joined-date phrase for the lifetime line.
  let joinedPhrase = "since you joined Compound";
  if (joinedAt) {
    const d = new Date(joinedAt);
    joinedPhrase = `since ${d.toLocaleDateString("en-US", { month: "short", year: "numeric" })}`;
  }

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Taxes"
        title={`Interest Paid in ${thisYear}`}
        description="Every interest charge across your credit cards and loans, pulled directly from your bank feeds."
      />

      {!hasData ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-8 text-center">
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
              {lastMonthCents > 0 && (
                <p className={`text-xs mt-1 ${momDelta > 0 ? "text-rose-600" : "text-emerald-600"}`}>
                  {momDelta > 0 ? "↑" : "↓"} {fmt(Math.abs(momDelta))} vs last month
                  {Math.abs(momPct) >= 1 && <> ({momPct > 0 ? "+" : ""}{momPct.toFixed(0)}%)</>}
                </p>
              )}
              {lastYearCents > 0 && !lastMonthCents && (
                <p className="text-xs text-rose-600/70 mt-1">vs {fmt(lastYearCents)} in {lastYear}</p>
              )}
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Projected full year</p>
              <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(projectedYearCents)}</p>
              <p className="text-xs text-slate-400 mt-1">at current monthly pace</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Opportunity cost</p>
              <p className="text-2xl font-bold text-brand-green">{fmt(oppCostCents)}</p>
              <p className="text-xs text-slate-400 mt-1">if invested 10yr @ 7%</p>
            </div>
          </div>

          {/* Lifetime + income-share line */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-5 flex flex-wrap gap-x-8 gap-y-2 items-baseline">
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mr-2">Lifetime</span>
              <span className="text-lg font-bold text-brand-black dark:text-white">{fmt(lifetimeCents)}</span>
              <span className="text-xs text-slate-400 ml-2">{joinedPhrase}</span>
            </div>
            {annualIncomeCents > 0 && (
              <div>
                <span className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mr-2">% of take-home</span>
                <span className="text-lg font-bold text-rose-700 dark:text-rose-300">{interestIncomePct.toFixed(1)}%</span>
                <span className="text-xs text-slate-400 ml-2">going to interest</span>
              </div>
            )}
          </div>

          {/* Biggest culprit callout + inline payoff slider */}
          {topAccount && perAccountByDollars.length > 1 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-2xl p-5">
              <p className="text-xs font-bold text-amber-700 dark:text-amber-300 uppercase tracking-wider mb-1">Biggest interest source</p>
              <p className="text-sm text-brand-black dark:text-white">
                <span className="font-semibold">{topAccount.name}</span>
                {topAccount.institution ? <span className="text-slate-500 dark:text-slate-400"> · {topAccount.institution}</span> : null}
                {" "}is generating <span className="font-bold">{fmt(topAccount.cents)}</span> of your {thisYear} interest
                {topAccount.aprBps
                  ? <> at <b>{(topAccount.aprBps / 100).toFixed(2)}% APR</b></>
                  : topAccount.effectiveAprBps
                    ? <> at ~<b>{(topAccount.effectiveAprBps / 100).toFixed(1)}% APR</b> (est.)</>
                    : null}
                .
              </p>
              {topAccount.balanceCents > 0 && (topAccount.aprBps || topAccount.effectiveAprBps) && (
                <PayoffSlider
                  balanceCents={topAccount.balanceCents}
                  aprBps={topAccount.aprBps ?? topAccount.effectiveAprBps ?? 0}
                  baselineMonthlyCents={Math.max(
                    // 2% of balance — typical CC issuer minimum.
                    Math.round(topAccount.balanceCents * 0.02),
                    // …or the user's current monthly interest accrual + a token
                    // principal so the slider always starts paying things down.
                    Math.round(topAccount.annualizedCents / 12) + 5000,
                  )}
                />
              )}
            </div>
          )}

          {/* Refi / balance-transfer prompts — high-APR accounts with real burn */}
          {(refiCandidates.length > 0 || balanceTransferCandidates.length > 0) && (
            <div className="bg-violet-50 dark:bg-violet-950/20 border border-violet-200 dark:border-violet-900 rounded-2xl p-5 space-y-2">
              <h3 className="text-sm font-bold text-violet-900 dark:text-violet-200">Worth Shopping the Rate</h3>
              {balanceTransferCandidates.map((p) => (
                <p key={`bt-${p.accountId}`} className="text-xs text-violet-900 dark:text-violet-200">
                  <b>{p.name}</b> at {((p.aprBps ?? p.effectiveAprBps ?? 0) / 100).toFixed(1)}%
                  {p.aprBps ? "" : " (est.)"} is high enough that a <b>0% intro balance-transfer card</b>
                  {" "}(typical 18-21 month promo) could redirect most of this {fmt(p.cents)} to principal.
                </p>
              ))}
              {refiCandidates.map((p) => (
                <p key={`refi-${p.accountId}`} className="text-xs text-violet-900 dark:text-violet-200">
                  <b>{p.name}</b> at {((p.aprBps ?? p.effectiveAprBps ?? 0) / 100).toFixed(2)}%
                  {p.aprBps ? "" : " (est.)"} is above the current 30-yr mortgage benchmark — a refinance quote
                  is worth pulling, especially if you plan to stay 5+ more years.
                </p>
              ))}
            </div>
          )}

          {/* Per-account breakdown (by dollars) */}
          {perAccountByDollars.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-white px-5 py-4 border-b border-stone-100 dark:border-gray-800">
                By account ({thisYear})
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {perAccountByDollars.map((p) => {
                  const meta = KIND_META[p.kind];
                  const pctOfTotal = ytdCents > 0 ? (p.cents / ytdCents) * 100 : 0;
                  const showApr   = p.aprBps ?? p.effectiveAprBps;
                  return (
                    <div key={p.accountId ?? p.name} className="px-5 py-3">
                      <div className="flex items-center gap-3 mb-1.5">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-brand-black dark:text-white truncate">
                            {p.name}
                            {p.institution ? <span className="text-slate-500 dark:text-slate-400 font-normal"> · {p.institution}</span> : null}
                          </p>
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className={`text-xs font-medium ${meta.tone}`}>
                              {meta.label}
                              {p.aprBps
                                ? ` · ${(p.aprBps / 100).toFixed(2)}% APR`
                                : p.effectiveAprBps
                                  ? ` · ~${(p.effectiveAprBps / 100).toFixed(1)}% APR (est.)`
                                  : ""}
                            </p>
                            {!showApr && p.accountId && (
                              <ManualAprForm
                                accountId={p.accountId}
                                accountName={p.name}
                                balanceCents={p.balanceCents}
                                debtId={p.debtId}
                                debtType={kindToDebtType(p.kind)}
                              />
                            )}
                          </div>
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

          {/* APR-weighted ranking — avalanche-method recommendation */}
          {perAccountByApr.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-white px-5 py-4 border-b border-stone-100 dark:border-gray-800">
                Pay off in this order (highest APR first)
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {perAccountByApr.slice(0, 5).map((p, idx) => {
                  const bps = p.aprBps ?? p.effectiveAprBps ?? 0;
                  // Marginal payoff value: each $1 of principal you knock off
                  // saves bps/10000 of interest per year, forever (until paid).
                  // Multiplied by $100/month for a relatable framing.
                  const annualSavedPer100 = Math.round(100 * 100 * (bps / 10000));
                  return (
                    <div key={`apr-${p.accountId}`} className="px-5 py-3 flex items-center gap-3">
                      <span className="text-lg font-bold text-slate-300 dark:text-slate-600 w-6 shrink-0">{idx + 1}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-black dark:text-white truncate">{p.name}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {(bps / 100).toFixed(2)}% APR{p.aprBps ? "" : " (est.)"} · every extra $100/mo saves ~{fmt(annualSavedPer100)}/yr in interest
                        </p>
                      </div>
                      <span className="text-xs font-semibold text-rose-600 shrink-0">{fmt(p.cents)}</span>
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
              <ul className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 mb-2">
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
              <Inline1098Form
                taxYear={thisYear}
                mortgageEstCents={byKind.mortgage}
                studentEstCents={byKind.student}
                mortgage1098Cents={taxInputs.mortgageInterest1098Cents}
                student1098Cents={taxInputs.studentLoanInterest1098ECents}
              />
              <Link href="/app/taxes" className="block mt-3 text-xs font-semibold text-brand-green hover:underline">
                Or open the full Tax Summary →
              </Link>
            </div>
          )}

          {/* Stacked monthly bar chart by kind */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-brand-black dark:text-white">Last 13 months</h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
                {(["credit_card","mortgage","student","auto","other"] as InterestKind[]).map((k) => (
                  byKind[k] > 0 && (
                    <span key={k} className="flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <span className={`w-2 h-2 rounded-sm ${KIND_META[k].barColor}`} />
                      {KIND_META[k].label}
                    </span>
                  )
                ))}
              </div>
            </div>
            <div className="flex items-end gap-1.5 h-32">
              {monthly.length === 0 ? (
                <p className="text-xs text-slate-400 italic">No data yet for this window.</p>
              ) : monthly.map((m) => {
                const stack = stackedByMonth.get(m.ym);
                const order: InterestKind[] = ["credit_card", "mortgage", "student", "auto", "other"];
                return (
                  <div key={m.ym} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                    <div
                      className="w-full flex flex-col-reverse rounded-t-sm overflow-hidden"
                      style={{ height: `${Math.max(2, (m.total / maxMonth) * 100)}%` }}
                      title={`${monthLabel(m.ym)}: ${fmt(m.total)}`}
                    >
                      {stack && order.map((k) => {
                        const h = m.total > 0 ? (stack[k] / m.total) * 100 : 0;
                        if (h === 0) return null;
                        return <div key={k} className={KIND_META[k].barColor} style={{ height: `${h}%` }} />;
                      })}
                    </div>
                    <span className="text-[10px] text-slate-400 truncate w-full text-center">{m.ym.slice(5)}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Recent charges */}
          {txns.length > 0 && (
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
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
    </PageShell>
  );
}

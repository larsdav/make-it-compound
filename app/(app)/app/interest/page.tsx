import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import {
  getInterestSummary,
  kindToDebtType,
  REFI_THRESHOLD_BPS,
  BT_THRESHOLD_BPS,
  type InterestKind,
} from "@/lib/interest/summary";
import { Inline1098Form, ManualAprForm, PayoffSlider } from "./InterestClient";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { fmtCents, fmtCentsRound as fmt } from "@/lib/format";

export const metadata: Metadata = {
  title: "Interest Paid",
  robots: { index: false, follow: false },
};

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

const KIND_META: Record<InterestKind, { label: string; tone: string; barColor: string; deductible: string | null }> = {
  mortgage:    { label: "Mortgage",       tone: "text-indigo-700 dark:text-indigo-300", barColor: "bg-indigo-400", deductible: "Deductible on Schedule A (1098 Box 1)" },
  student:     { label: "Student loans",  tone: "text-sky-700 dark:text-sky-300",       barColor: "bg-sky-400",     deductible: "Above-the-line, up to $2,500/yr (1098-E)" },
  credit_card: { label: "Credit cards",   tone: "text-rose-700 dark:text-rose-300",     barColor: "bg-rose-400",    deductible: null },
  auto:        { label: "Auto loans",     tone: "text-amber-700 dark:text-amber-300",   barColor: "bg-amber-400",   deductible: null },
  other:       { label: "Other interest", tone: "text-gray-700 dark:text-ink-50/80",   barColor: "bg-gray-400",   deductible: null },
};

export default async function InterestPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const now = new Date();

  // Shared aggregation — same data source as GET /api/interest (mobile).
  const summary = await getInterestSummary(user.id, env, now);
  const {
    year: thisYear,
    ytdCents,
    lastYearCents,
    lifetimeCents,
    joinedAt,
    monthsElapsed,
    projectedYearCents,
    householdMonthlyIncomeCents,
    monthly,
    accounts: perAccountEnriched,
    byKind,
    recentCharges: txns,
    taxInputs,
  } = summary;

  const lastYear = thisYear - 1;
  const thisMonth = `${thisYear}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const lastMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastMonth = `${lastMonthDate.getUTCFullYear()}-${String(lastMonthDate.getUTCMonth() + 1).padStart(2, "0")}`;

  // ── Rank #1: by dollars (where the actual interest is going)
  const perAccountByDollars = [...perAccountEnriched].sort((a, b) => b.cents - a.cents);
  // ── Rank #2: by APR (avalanche-method recommendation). We rank by the
  // explicit-or-effective rate so accounts with no tracked APR but high
  // back-calced burn still surface.
  const perAccountByApr = [...perAccountEnriched]
    .filter((p) => (p.aprBps ?? p.effectiveAprBps ?? 0) > 0 && p.balanceCents > 0)
    .sort((a, b) => (b.aprBps ?? b.effectiveAprBps ?? 0) - (a.aprBps ?? a.effectiveAprBps ?? 0));

  const topAccount = perAccountByDollars[0];

  // MoM delta — current month vs prior month from the trailing series.
  const thisMonthCents = monthly.find((m) => m.ym === thisMonth)?.totalCents ?? 0;
  const lastMonthCents = monthly.find((m) => m.ym === lastMonth)?.totalCents ?? 0;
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

  const maxMonth = Math.max(1, ...monthly.map((m) => m.totalCents));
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
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-8 text-center">
          <p className="text-gray-400 text-sm mb-1">No interest charges detected yet.</p>
          <p className="text-xs text-gray-400">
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
            <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5">
              <p className="text-xs text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">Projected full year</p>
              <p className="text-2xl font-bold text-brand-black dark:text-ink-50">{fmt(projectedYearCents)}</p>
              <p className="text-xs text-gray-400 mt-1">At Current Monthly Pace</p>
            </div>
            <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5">
              <p className="text-xs text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">Opportunity Cost</p>
              <p className="text-2xl font-bold text-brand-green">{fmt(oppCostCents)}</p>
              <p className="text-xs text-gray-400 mt-1">If Invested 10yr @ 7%</p>
            </div>
          </div>

          {/* Lifetime + income-share line */}
          <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5 flex flex-wrap gap-x-8 gap-y-2 items-baseline">
            <div>
              <span className="text-xs text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mr-2">Lifetime</span>
              <span className="text-lg font-bold text-brand-black dark:text-ink-50">{fmt(lifetimeCents)}</span>
              <span className="text-xs text-gray-400 ml-2">{joinedPhrase}</span>
            </div>
            {annualIncomeCents > 0 && (
              <div>
                <span className="text-xs text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mr-2">% of take-home</span>
                <span className="text-lg font-bold text-rose-700 dark:text-rose-300">{interestIncomePct.toFixed(1)}%</span>
                <span className="text-xs text-gray-400 ml-2">Going to Interest</span>
              </div>
            )}
          </div>

          {/* Biggest culprit callout + inline payoff slider */}
          {topAccount && perAccountByDollars.length > 1 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-2xl p-5">
              <p className="text-xs font-bold text-amber-700 dark:text-amber-300 uppercase tracking-wider mb-1">Biggest interest source</p>
              <p className="text-sm text-brand-black dark:text-ink-50">
                <span className="font-semibold">{topAccount.name}</span>
                {topAccount.institution ? <span className="text-gray-500 dark:text-ink-50/65"> · {topAccount.institution}</span> : null}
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
            <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 px-5 py-4 border-b border-stone-100 dark:border-white/8">
                By Account ({thisYear})
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-white/8">
                {perAccountByDollars.map((p) => {
                  const meta = KIND_META[p.kind];
                  const pctOfTotal = ytdCents > 0 ? (p.cents / ytdCents) * 100 : 0;
                  const showApr   = p.aprBps ?? p.effectiveAprBps;
                  return (
                    <div key={p.accountId ?? p.name} className="px-5 py-3">
                      <div className="flex items-center gap-3 mb-1.5">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
                            {p.name}
                            {p.institution ? <span className="text-gray-500 dark:text-ink-50/65 font-normal"> · {p.institution}</span> : null}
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
                          <p className="text-[10px] text-gray-400">{pctOfTotal.toFixed(0)}% of total</p>
                        </div>
                      </div>
                      <div className="h-1 bg-stone-100 dark:bg-ink-750 rounded-full overflow-hidden">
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
            <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 px-5 py-4 border-b border-stone-100 dark:border-white/8">
                Pay Off in This Order (Highest APR First)
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-white/8">
                {perAccountByApr.slice(0, 5).map((p, idx) => {
                  const bps = p.aprBps ?? p.effectiveAprBps ?? 0;
                  // Marginal payoff value: each $1 of principal you knock off
                  // saves bps/10000 of interest per year, forever (until paid).
                  // Multiplied by $100/month for a relatable framing.
                  const annualSavedPer100 = Math.round(100 * 100 * (bps / 10000));
                  return (
                    <div key={`apr-${p.accountId}`} className="px-5 py-3 flex items-center gap-3">
                      <span className="text-lg font-bold text-gray-300 dark:text-ink-50/40 w-6 shrink-0">{idx + 1}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{p.name}</p>
                        <p className="text-xs text-gray-500 dark:text-ink-50/65">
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
            <div className="bg-brand-cream/50 dark:bg-ink-800/50 border border-stone-200 dark:border-white/8 rounded-2xl p-5">
              <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">
                Some of this is tax-deductible
              </h3>
              <ul className="text-xs text-gray-600 dark:text-ink-50/65 space-y-1.5 mb-2">
                {byKind.mortgage > 0 && (
                  <li>
                    <span className="font-semibold text-brand-black dark:text-ink-50">{fmt(byKind.mortgage)}</span> mortgage interest —
                    deductible on Schedule A. Use the exact amount from your lender&apos;s <b>1098 Box 1</b> (this estimate
                    can drift from the official figure).
                  </li>
                )}
                {byKind.student > 0 && (
                  <li>
                    <span className="font-semibold text-brand-black dark:text-ink-50">{fmt(byKind.student)}</span> student loan interest —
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
          <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Last 13 months</h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
                {(["credit_card","mortgage","student","auto","other"] as InterestKind[]).map((k) => (
                  byKind[k] > 0 && (
                    <span key={k} className="flex items-center gap-1 text-gray-500 dark:text-ink-50/65">
                      <span className={`w-2 h-2 rounded-sm ${KIND_META[k].barColor}`} />
                      {KIND_META[k].label}
                    </span>
                  )
                ))}
              </div>
            </div>
            <div className="flex items-end gap-1.5 h-32">
              {monthly.length === 0 ? (
                <p className="text-xs text-gray-400 italic">No data yet for this window.</p>
              ) : monthly.map((m) => {
                const stack = m.byKind;
                const order: InterestKind[] = ["credit_card", "mortgage", "student", "auto", "other"];
                return (
                  <div key={m.ym} className="flex-1 flex flex-col items-center gap-1.5 min-w-0">
                    <div
                      className="w-full flex flex-col-reverse rounded-t-sm overflow-hidden"
                      style={{ height: `${Math.max(2, (m.totalCents / maxMonth) * 100)}%` }}
                      title={`${monthLabel(m.ym)}: ${fmt(m.totalCents)}`}
                    >
                      {order.map((k) => {
                        const h = m.totalCents > 0 ? (stack[k] / m.totalCents) * 100 : 0;
                        if (h === 0) return null;
                        return <div key={k} className={KIND_META[k].barColor} style={{ height: `${h}%` }} />;
                      })}
                    </div>
                    <span className="text-[10px] text-gray-400 truncate w-full text-center">{m.ym.slice(5)}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Recent charges */}
          {txns.length > 0 && (
            <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 px-5 py-4 border-b border-stone-100 dark:border-white/8">
                Recent interest charges
              </h2>
              <div className="divide-y divide-stone-50 dark:divide-white/8">
                {txns.slice(0, 12).map((t, i) => (
                  <div key={`${t.date}-${i}`} className="flex items-center gap-3 px-5 py-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
                        {t.merchant}
                      </p>
                      <p className="text-xs text-gray-400 truncate">
                        {t.institutionName ? `${t.institutionName} · ` : ""}{t.accountName ?? "Account"} · {t.date}
                      </p>
                    </div>
                    <span className="text-sm font-semibold text-rose-600 shrink-0">{fmtCents(t.amountCents)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Action CTA — turn awareness into action */}
          <div className="bg-brand-green/5 dark:bg-pine/10 border border-brand-green/20 rounded-2xl p-5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-bold text-brand-black dark:text-ink-50">Build a Plan to Eliminate This</p>
              <p className="text-xs text-gray-600 dark:text-ink-50/65 mt-0.5">
                Run avalanche or snowball payoff scenarios against your tracked debts.
              </p>
            </div>
            <Link
              href="/app/goals"
              className="shrink-0 inline-flex items-center gap-1 bg-brand-green dark:bg-pine-deep text-white text-xs font-bold px-4 py-2 rounded-xl hover:bg-brand-green/90"
            >
              Open payoff plan →
            </Link>
          </div>
        </>
      )}

      <div className="bg-brand-cream/50 dark:bg-ink-800/50 border border-stone-200 dark:border-white/8 rounded-2xl p-5">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Don&apos;t double-count card payments</h3>
        <p className="text-xs text-gray-600 dark:text-ink-50/65">
          When you pay a credit card from checking, Compound treats the transfer as a transfer — not new spending —
          so the original purchases you made on that card stay categorized correctly without being counted twice.
          Only the interest portion shows up here.
        </p>
      </div>
    </PageShell>
  );
}

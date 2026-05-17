'use client';

import { useState, useMemo } from 'react';
import Tooltip, { InfoIcon } from '@/components/portal/Tooltip';

// ── Types ─────────────────────────────────────────────────────────────────────

interface DebtRow {
  id: string;
  name: string;
  balance: string;
  apr: string;
  minPayment: string;
}

interface SimResult {
  months: number | null;
  totalInterest: number;
  firstDebtPaidOffMonth: number | null;
}

type Strategy = 'minimum' | 'snowball' | 'avalanche';

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseNum(s: string): number {
  const n = parseFloat(s.replace(/,/g, ''));
  return isNaN(n) || n < 0 ? 0 : n;
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDuration(months: number | null): string {
  if (months === null) return 'Never';
  if (months === 0) return 'Already paid!';
  const years = Math.floor(months / 12);
  const mo = months % 12;
  if (years === 0) return `${mo} mo`;
  if (mo === 0) return `${years} yr${years > 1 ? 's' : ''}`;
  return `${years} yr${years > 1 ? 's' : ''} ${mo} mo`;
}

function formatPayoffDate(months: number | null): string {
  if (months === null) return '—';
  const date = new Date();
  date.setMonth(date.getMonth() + months);
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

// ── Simulation ────────────────────────────────────────────────────────────────
//
// Total monthly budget = sum(all minimums) + extra.
// Non-target debts receive their minimum; target gets everything left.
// Freed minimums from paid-off debts cascade naturally to the target.

function simulate(
  debts: Array<{ balance: number; apr: number; minPayment: number }>,
  extraMonthly: number,
  strategy: Strategy
): SimResult {
  if (debts.length === 0 || debts.every(d => d.balance === 0)) {
    return { months: 0, totalInterest: 0, firstDebtPaidOffMonth: null };
  }

  const balances = debts.map(d => d.balance);
  const hadBalance = debts.map(d => d.balance > 0.01);
  let totalInterest = 0;
  let month = 0;
  let firstDebtPaidOffMonth: number | null = null;
  const MAX_MONTHS = 600;

  while (balances.some(b => b > 0.01) && month < MAX_MONTHS) {
    month++;

    // Accrue interest
    for (let i = 0; i < debts.length; i++) {
      const bal = balances[i]!;
      const debt = debts[i]!;
      if (bal > 0.01) {
        const interest = bal * (debt.apr / 100 / 12);
        totalInterest += interest;
        balances[i] = bal + interest;
      }
    }

    if (strategy === 'minimum') {
      for (let i = 0; i < debts.length; i++) {
        const bal = balances[i]!;
        if (bal > 0.01) {
          const pay = Math.min(debts[i]!.minPayment, bal);
          balances[i] = bal - pay < 0.01 ? 0 : bal - pay;
        }
      }
    } else {
      const activeIdx = debts.map((_, i) => i).filter(i => balances[i]! > 0.01);
      if (activeIdx.length === 0) break;

      let targetIdx = activeIdx[0]!;
      if (strategy === 'avalanche') {
        targetIdx = activeIdx.reduce(
          (best, i) => debts[i]!.apr > debts[best]!.apr ? i : best,
          activeIdx[0]!
        );
      } else {
        targetIdx = activeIdx.reduce(
          (best, i) => balances[i]! < balances[best]! ? i : best,
          activeIdx[0]!
        );
      }

      const totalBudget = debts.reduce((sum, d) => sum + d.minPayment, 0) + extraMonthly;
      let used = 0;

      for (let i = 0; i < debts.length; i++) {
        if (i === targetIdx) continue;
        const bal = balances[i]!;
        if (bal > 0.01) {
          const pay = Math.min(debts[i]!.minPayment, bal);
          balances[i] = bal - pay < 0.01 ? 0 : bal - pay;
          used += pay;
        }
      }

      const targetBal = balances[targetIdx]!;
      const targetPay = Math.min(totalBudget - used, targetBal);
      balances[targetIdx] = targetBal - targetPay < 0.01 ? 0 : targetBal - targetPay;
    }

    // Record the first month any debt is eliminated
    if (firstDebtPaidOffMonth === null) {
      for (let i = 0; i < debts.length; i++) {
        if (hadBalance[i]! && balances[i] === 0) {
          firstDebtPaidOffMonth = month;
          break;
        }
      }
    }
  }

  return {
    months: month >= MAX_MONTHS ? null : month,
    totalInterest: Math.round(totalInterest),
    firstDebtPaidOffMonth,
  };
}

// ── Default data ──────────────────────────────────────────────────────────────

let _nextId = 3;

const DEFAULT_DEBTS: DebtRow[] = [
  { id: '1', name: 'Credit Card', balance: '5000', apr: '22.99', minPayment: '150' },
  { id: '2', name: 'Car Loan', balance: '12000', apr: '6.50', minPayment: '320' },
];

// ── Subcomponents ─────────────────────────────────────────────────────────────

function InputField({
  label, prefix, suffix, value, placeholder, onChange, step, max,
}: {
  label: string; prefix?: string; suffix?: string; value: string;
  placeholder: string; onChange: (v: string) => void; step?: string; max?: string;
}) {
  return (
    <div>
      <label className="md:hidden text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1 block">
        {label}
      </label>
      <div className="relative">
        {prefix && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm pointer-events-none">
            {prefix}
          </span>
        )}
        <input
          type="number"
          inputMode="decimal"
          min="0"
          max={max}
          step={step}
          placeholder={placeholder}
          value={value}
          onChange={e => onChange(e.target.value)}
          className={`w-full py-2.5 rounded-xl border border-slate-200 text-sm text-brand-black placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent ${prefix ? 'pl-6 pr-3' : suffix ? 'pl-3 pr-7' : 'px-3'}`}
        />
        {suffix && (
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm pointer-events-none">
            {suffix}
          </span>
        )}
      </div>
    </div>
  );
}

function StatRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div>
      <p className="text-xs text-slate-400 uppercase tracking-wide mb-0.5">{label}</p>
      <p className={`text-sm font-semibold ${highlight ? 'text-brand-green' : 'text-brand-black'}`}>
        {value}
      </p>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function DebtPayoffCalculator() {
  const [debts, setDebts] = useState<DebtRow[]>(DEFAULT_DEBTS);
  const [extra, setExtra] = useState('200');

  const parsedDebts = useMemo(
    () => debts.map(d => ({
      balance: parseNum(d.balance),
      apr: parseNum(d.apr),
      minPayment: parseNum(d.minPayment),
    })),
    [debts]
  );

  const extraNum = parseNum(extra);

  const results = useMemo(() => ({
    minimum: simulate(parsedDebts, 0, 'minimum'),
    snowball: simulate(parsedDebts, extraNum, 'snowball'),
    avalanche: simulate(parsedDebts, extraNum, 'avalanche'),
  }), [parsedDebts, extraNum]);

  function addDebt() {
    setDebts(prev => [...prev, { id: String(_nextId++), name: '', balance: '', apr: '', minPayment: '' }]);
  }
  function removeDebt(id: string) {
    setDebts(prev => prev.filter(d => d.id !== id));
  }
  function updateDebt(id: string, field: keyof DebtRow, value: string) {
    setDebts(prev => prev.map(d => d.id === id ? { ...d, [field]: value } : d));
  }

  const hasValidData = parsedDebts.some(d => d.balance > 0 && d.minPayment > 0);
  const totalBudget = parsedDebts.reduce((s, d) => s + d.minPayment, 0) + extraNum;

  // Cross-strategy insights
  const minMonths = results.minimum.months;
  const maxMonths = Math.max(
    results.minimum.months ?? 0,
    results.snowball.months ?? 0,
    results.avalanche.months ?? 0,
  );
  const avalancheVsMin = results.minimum.totalInterest - results.avalanche.totalInterest;
  const snowballVsMin = results.minimum.totalInterest - results.snowball.totalInterest;
  const avalancheVsSnowball = results.snowball.totalInterest - results.avalanche.totalInterest;
  const snowballTimeSooner = minMonths !== null && results.snowball.months !== null
    ? minMonths - results.snowball.months : null;
  const avalancheTimeSooner = minMonths !== null && results.avalanche.months !== null
    ? minMonths - results.avalanche.months : null;
  // How many months sooner snowball eliminates its first debt vs avalanche
  const snowballFirstWinAdvantage =
    results.snowball.firstDebtPaidOffMonth !== null &&
    results.avalanche.firstDebtPaidOffMonth !== null &&
    results.snowball.firstDebtPaidOffMonth < results.avalanche.firstDebtPaidOffMonth
      ? results.avalanche.firstDebtPaidOffMonth - results.snowball.firstDebtPaidOffMonth
      : null;

  return (
    <div className="space-y-6">

      {/* ── Debt inputs ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
        <h2 className="text-lg font-bold text-brand-black mb-6">Your Debts</h2>

        <div className="hidden md:grid md:grid-cols-[1fr_138px_112px_138px_36px] gap-3 mb-2 px-1">
          {(['Debt Name', 'Balance'] as const).map(h => (
            <span key={h} className="text-xs font-semibold text-slate-400 uppercase tracking-wide">{h}</span>
          ))}
          <Tooltip content="Annual Percentage Rate — your yearly interest rate. Higher APR means more interest accrues each month." side="top">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide inline-flex items-center gap-1 cursor-default">
              APR (%) <InfoIcon className="text-slate-300" />
            </span>
          </Tooltip>
          <Tooltip content="The minimum payment your lender requires each month. Paying only the minimum keeps you in debt the longest." side="top">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide inline-flex items-center gap-1 cursor-default">
              Min. Payment <InfoIcon className="text-slate-300" />
            </span>
          </Tooltip>
          <span />
        </div>

        <div className="space-y-4 md:space-y-2">
          {debts.map((debt, idx) => (
            <div
              key={debt.id}
              className="p-4 md:p-0 rounded-2xl bg-slate-50 md:bg-transparent border border-slate-100 md:border-0 md:grid md:grid-cols-[1fr_138px_112px_138px_36px] md:gap-3 md:items-center space-y-3 md:space-y-0"
            >
              <div className="flex items-center gap-2 md:contents">
                <div className="flex-1 md:contents">
                  <label className="md:hidden text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1 block">
                    Debt Name
                  </label>
                  <input
                    type="text"
                    placeholder={`Debt ${idx + 1}`}
                    value={debt.name}
                    onChange={e => updateDebt(debt.id, 'name', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-brand-black placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent bg-white"
                  />
                </div>
                <button
                  onClick={() => removeDebt(debt.id)}
                  disabled={debts.length === 1}
                  className="md:hidden shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-slate-300 hover:text-red-400 hover:bg-red-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                  aria-label="Remove debt"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="grid grid-cols-3 gap-3 md:contents">
                <InputField label="Balance" prefix="$" value={debt.balance} placeholder="0" onChange={v => updateDebt(debt.id, 'balance', v)} />
                <InputField label="APR (%)" suffix="%" value={debt.apr} placeholder="0.00" step="0.01" max="100" onChange={v => updateDebt(debt.id, 'apr', v)} />
                <InputField label="Min. Payment" prefix="$" value={debt.minPayment} placeholder="0" onChange={v => updateDebt(debt.id, 'minPayment', v)} />
              </div>

              <button
                onClick={() => removeDebt(debt.id)}
                disabled={debts.length === 1}
                className="hidden md:flex w-8 h-8 items-center justify-center rounded-lg text-slate-300 hover:text-red-400 hover:bg-red-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                aria-label="Remove debt"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          ))}
        </div>

        <button
          onClick={addDebt}
          className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add another debt
        </button>

        <div className="mt-8 pt-6 border-t border-slate-100">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
            <div className="flex-1">
              <Tooltip content="Any amount you can pay beyond all your minimums. Even $50–$100 extra per month can shave years off your payoff and save thousands in interest." side="top">
                <p className="text-sm font-semibold text-brand-black mb-0.5 inline-flex items-center gap-1.5 cursor-default">
                  Extra monthly payment <InfoIcon className="text-slate-400" />
                </p>
              </Tooltip>
              <p className="text-xs text-slate-500 leading-relaxed">
                Any amount above your minimums you can throw at debt each month. Snowball and avalanche use this.
              </p>
            </div>
            <div className="relative w-full sm:w-36 shrink-0">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm pointer-events-none">$</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                placeholder="0"
                value={extra}
                onChange={e => setExtra(e.target.value)}
                className="w-full pl-6 pr-3 py-2.5 rounded-xl border border-slate-200 text-sm text-brand-black focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
              />
            </div>
          </div>
        </div>
      </div>

      {/* ── Results ── */}
      {hasValidData ? (
        <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-2">
            <h2 className="text-lg font-bold text-brand-black">Your Results</h2>
            <span className="text-sm text-slate-500">
              Total budget:{' '}
              <span className="font-semibold text-brand-black">{formatCurrency(totalBudget)}/mo</span>
            </span>
          </div>

          {/* Summary insight */}
          {avalancheVsSnowball > 0 && snowballFirstWinAdvantage !== null && (
            <div className="bg-brand-cream rounded-xl px-4 py-3 mb-6 text-sm text-slate-600 leading-relaxed">
              Avalanche saves you{' '}
              <span className="font-semibold text-brand-black">{formatCurrency(avalancheVsSnowball)} more</span>{' '}
              than Snowball. Snowball gets you your first debt eliminated{' '}
              <span className="font-semibold text-brand-black">
                {formatDuration(snowballFirstWinAdvantage)} sooner
              </span>
              . Both beat minimums — pick the one that keeps you motivated.
            </div>
          )}
          {avalancheVsSnowball > 0 && snowballFirstWinAdvantage === null && (
            <div className="bg-brand-cream rounded-xl px-4 py-3 mb-6 text-sm text-slate-600 leading-relaxed">
              Both strategies beat minimums-only. Avalanche saves the most interest;
              Snowball builds momentum by clearing debts faster.
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">

            {/* ── Minimum card ── */}
            <div className="rounded-2xl p-6 border-2 border-slate-100 bg-slate-50 flex flex-col">
              <span className="self-start text-xs font-bold text-slate-400 uppercase tracking-wider bg-slate-200 px-2.5 py-1 rounded-full mb-4">
                Baseline
              </span>
              <p className="text-sm font-bold text-brand-black mb-0.5">Minimum Payments</p>
              <p className="text-xs text-slate-500 mb-5 leading-relaxed">
                Pay only the required minimum each month. No extra.
              </p>

              <div className="space-y-3 flex-1">
                <div>
                  <p className="text-xs text-slate-400 uppercase tracking-wide mb-1">Time to Payoff</p>
                  <p className={`text-3xl font-bold leading-none ${results.minimum.months === null ? 'text-red-400 text-xl' : 'text-brand-black'}`}>
                    {formatDuration(results.minimum.months)}
                  </p>
                </div>
                {results.minimum.months !== null && (
                  <StatRow label="Debt-Free Date" value={formatPayoffDate(results.minimum.months)} />
                )}
                <StatRow label="Total Interest" value={formatCurrency(results.minimum.totalInterest)} />
              </div>

              {/* Progress bar */}
              <div className="mt-5 pt-4 border-t border-slate-200">
                <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                  <div className="h-full bg-slate-400 rounded-full w-full" />
                </div>
                <p className="text-xs text-slate-400 mt-1.5">Payoff timeline</p>
              </div>
            </div>

            {/* ── Snowball card ── */}
            <div className="rounded-2xl p-6 border-2 border-amber-200 bg-amber-50 flex flex-col">
              <span className="self-start text-xs font-bold text-amber-700 uppercase tracking-wider bg-amber-100 px-2.5 py-1 rounded-full mb-4">
                Best for Momentum
              </span>
              <Tooltip content="Pay off your smallest balance first, regardless of interest rate. Each debt you eliminate frees up cash and motivation to tackle the next one." side="top">
                <p className="text-sm font-bold text-brand-black mb-0.5 inline-flex items-center gap-1.5 cursor-default">
                  Debt Snowball <InfoIcon className="text-slate-400" />
                </p>
              </Tooltip>
              <p className="text-xs text-slate-500 mb-5 leading-relaxed">
                Smallest balance first — early wins build the habit that keeps you going.
              </p>

              <div className="space-y-3 flex-1">
                <div>
                  <p className="text-xs text-slate-400 uppercase tracking-wide mb-1">Time to Payoff</p>
                  <div className="flex items-end gap-2">
                    <p className={`text-3xl font-bold leading-none ${results.snowball.months === null ? 'text-red-400 text-xl' : 'text-brand-black'}`}>
                      {formatDuration(results.snowball.months)}
                    </p>
                    {snowballTimeSooner !== null && snowballTimeSooner > 0 && (
                      <span className="text-xs font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-lg mb-0.5 whitespace-nowrap">
                        {formatDuration(snowballTimeSooner)} sooner
                      </span>
                    )}
                  </div>
                </div>
                {results.snowball.months !== null && (
                  <StatRow label="Debt-Free Date" value={formatPayoffDate(results.snowball.months)} />
                )}
                <StatRow label="Total Interest" value={formatCurrency(results.snowball.totalInterest)} />
                {snowballVsMin > 0 && (
                  <StatRow label="Saved vs Minimums" value={`${formatCurrency(snowballVsMin)}`} highlight />
                )}
              </div>

              {/* Snowball-specific win: first debt gone */}
              {results.snowball.firstDebtPaidOffMonth !== null && (
                <div className="mt-4 p-3 bg-amber-100 rounded-xl">
                  <p className="text-xs font-bold text-amber-800 mb-0.5">
                    First debt gone in {formatDuration(results.snowball.firstDebtPaidOffMonth)}
                  </p>
                  {snowballFirstWinAdvantage !== null && snowballFirstWinAdvantage > 0 ? (
                    <p className="text-xs text-amber-700">
                      {formatDuration(snowballFirstWinAdvantage)} before Avalanche would
                    </p>
                  ) : (
                    <p className="text-xs text-amber-700">Your first psychological win</p>
                  )}
                </div>
              )}

              {/* Progress bar */}
              <div className="mt-5 pt-4 border-t border-amber-200">
                <div className="h-1.5 bg-amber-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-amber-400 rounded-full transition-all duration-500"
                    style={{ width: maxMonths > 0 ? `${((results.snowball.months ?? maxMonths) / maxMonths) * 100}%` : '100%' }}
                  />
                </div>
                <p className="text-xs text-amber-600 mt-1.5">vs baseline above</p>
              </div>
            </div>

            {/* ── Avalanche card ── */}
            <div className="rounded-2xl p-6 border-2 border-brand-green bg-brand-green-light flex flex-col">
              <span className="self-start text-xs font-bold text-brand-green uppercase tracking-wider bg-white px-2.5 py-1 rounded-full mb-4">
                Lowest Cost
              </span>
              <Tooltip content="Pay off your highest interest rate first, regardless of balance size. This minimizes total interest paid — the mathematically optimal approach." side="top">
                <p className="text-sm font-bold text-brand-black mb-0.5 inline-flex items-center gap-1.5 cursor-default">
                  Debt Avalanche <InfoIcon className="text-slate-400" />
                </p>
              </Tooltip>
              <p className="text-xs text-slate-500 mb-5 leading-relaxed">
                Highest interest rate first — mathematically minimizes what you pay.
              </p>

              <div className="space-y-3 flex-1">
                <div>
                  <p className="text-xs text-slate-400 uppercase tracking-wide mb-1">Time to Payoff</p>
                  <div className="flex items-end gap-2">
                    <p className={`text-3xl font-bold leading-none ${results.avalanche.months === null ? 'text-red-400 text-xl' : 'text-brand-green'}`}>
                      {formatDuration(results.avalanche.months)}
                    </p>
                    {avalancheTimeSooner !== null && avalancheTimeSooner > 0 && (
                      <span className="text-xs font-semibold text-brand-green bg-white px-2 py-0.5 rounded-lg mb-0.5 whitespace-nowrap">
                        {formatDuration(avalancheTimeSooner)} sooner
                      </span>
                    )}
                  </div>
                </div>
                {results.avalanche.months !== null && (
                  <StatRow label="Debt-Free Date" value={formatPayoffDate(results.avalanche.months)} />
                )}
                <StatRow label="Total Interest" value={formatCurrency(results.avalanche.totalInterest)} highlight />
                {avalancheVsMin > 0 && (
                  <StatRow label="Saved vs Minimums" value={formatCurrency(avalancheVsMin)} highlight />
                )}
              </div>

              {/* Avalanche-specific win: exact savings over snowball */}
              {avalancheVsSnowball > 0 && (
                <div className="mt-4 p-3 bg-white rounded-xl">
                  <p className="text-xs font-bold text-brand-green mb-0.5">
                    Saves {formatCurrency(avalancheVsSnowball)} more than Snowball
                  </p>
                  <p className="text-xs text-slate-500">
                    Same budget, less interest — the math wins
                  </p>
                </div>
              )}

              {/* Progress bar */}
              <div className="mt-5 pt-4 border-t border-brand-green/20">
                <div className="h-1.5 bg-white rounded-full overflow-hidden">
                  <div
                    className="h-full bg-brand-green rounded-full transition-all duration-500"
                    style={{ width: maxMonths > 0 ? `${((results.avalanche.months ?? maxMonths) / maxMonths) * 100}%` : '100%' }}
                  />
                </div>
                <p className="text-xs text-brand-green/60 mt-1.5">vs baseline above</p>
              </div>
            </div>

          </div>

          <p className="mt-6 text-xs text-slate-400 leading-relaxed">
            Results are estimates for educational purposes. Actual payoff times may vary based on your loan terms, fees, and payment timing.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-4">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
            </svg>
          </div>
          <p className="text-slate-500 text-sm">Enter your debt details above to see your payoff plan.</p>
        </div>
      )}
    </div>
  );
}

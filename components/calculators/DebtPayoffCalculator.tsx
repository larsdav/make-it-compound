'use client';

import { useState, useMemo } from 'react';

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
// Strategy: total monthly budget = sum(all minimums) + extra.
// Non-target debts receive their minimum; target debt receives everything left.
// Freed minimums from paid-off debts naturally cascade to the target.

function simulate(
  debts: Array<{ balance: number; apr: number; minPayment: number }>,
  extraMonthly: number,
  strategy: Strategy
): SimResult {
  if (debts.length === 0 || debts.every(d => d.balance === 0)) {
    return { months: 0, totalInterest: 0 };
  }

  const balances = debts.map(d => d.balance);
  let totalInterest = 0;
  let month = 0;
  const MAX_MONTHS = 600;

  while (balances.some(b => b > 0.01) && month < MAX_MONTHS) {
    month++;

    // Accrue interest on all active debts
    for (let i = 0; i < debts.length; i++) {
      if (balances[i] > 0.01) {
        const interest = balances[i] * (debts[i].apr / 100 / 12);
        totalInterest += interest;
        balances[i] += interest;
      }
    }

    if (strategy === 'minimum') {
      for (let i = 0; i < debts.length; i++) {
        if (balances[i] > 0.01) {
          const pay = Math.min(debts[i].minPayment, balances[i]);
          balances[i] -= pay;
          if (balances[i] < 0.01) balances[i] = 0;
        }
      }
    } else {
      const activeIdx = debts.map((_, i) => i).filter(i => balances[i] > 0.01);
      if (activeIdx.length === 0) break;

      let targetIdx = activeIdx[0];
      if (strategy === 'avalanche') {
        targetIdx = activeIdx.reduce(
          (best, i) => debts[i].apr > debts[best].apr ? i : best,
          activeIdx[0]
        );
      } else {
        targetIdx = activeIdx.reduce(
          (best, i) => balances[i] < balances[best] ? i : best,
          activeIdx[0]
        );
      }

      const totalBudget =
        debts.reduce((sum, d) => sum + d.minPayment, 0) + extraMonthly;
      let used = 0;

      for (let i = 0; i < debts.length; i++) {
        if (i === targetIdx) continue;
        if (balances[i] > 0.01) {
          const pay = Math.min(debts[i].minPayment, balances[i]);
          balances[i] -= pay;
          used += pay;
          if (balances[i] < 0.01) balances[i] = 0;
        }
      }

      const targetPay = Math.min(totalBudget - used, balances[targetIdx]);
      balances[targetIdx] -= targetPay;
      if (balances[targetIdx] < 0.01) balances[targetIdx] = 0;
    }
  }

  return {
    months: month >= MAX_MONTHS ? null : month,
    totalInterest: Math.round(totalInterest),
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
  label,
  prefix,
  suffix,
  value,
  placeholder,
  onChange,
  step,
  max,
}: {
  label: string;
  prefix?: string;
  suffix?: string;
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
  step?: string;
  max?: string;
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

// ── Main component ────────────────────────────────────────────────────────────

export default function DebtPayoffCalculator() {
  const [debts, setDebts] = useState<DebtRow[]>(DEFAULT_DEBTS);
  const [extra, setExtra] = useState('200');

  const parsedDebts = useMemo(
    () =>
      debts.map(d => ({
        balance: parseNum(d.balance),
        apr: parseNum(d.apr),
        minPayment: parseNum(d.minPayment),
      })),
    [debts]
  );

  const extraNum = parseNum(extra);

  const results = useMemo(
    () => ({
      minimum: simulate(parsedDebts, 0, 'minimum'),
      snowball: simulate(parsedDebts, extraNum, 'snowball'),
      avalanche: simulate(parsedDebts, extraNum, 'avalanche'),
    }),
    [parsedDebts, extraNum]
  );

  function addDebt() {
    setDebts(prev => [
      ...prev,
      { id: String(_nextId++), name: '', balance: '', apr: '', minPayment: '' },
    ]);
  }

  function removeDebt(id: string) {
    setDebts(prev => prev.filter(d => d.id !== id));
  }

  function updateDebt(id: string, field: keyof DebtRow, value: string) {
    setDebts(prev => prev.map(d => (d.id === id ? { ...d, [field]: value } : d)));
  }

  const hasValidData = parsedDebts.some(d => d.balance > 0 && d.minPayment > 0);

  // The avalanche strategy always pays the least interest — mark it as best
  // unless snowball somehow ties (floating-point edge case).
  const avalancheInterest = results.avalanche.totalInterest;
  const snowballInterest = results.snowball.totalInterest;
  const bestStrategy: Strategy =
    results.avalanche.months !== null &&
    (results.snowball.months === null || avalancheInterest <= snowballInterest)
      ? 'avalanche'
      : 'snowball';

  const strategies: Array<{
    key: Strategy;
    label: string;
    description: string;
  }> = [
    {
      key: 'minimum',
      label: 'Minimum Payments',
      description: 'Pay only the required minimum on each debt every month.',
    },
    {
      key: 'snowball',
      label: 'Debt Snowball',
      description: 'Pay off smallest balances first for quick wins and motivation.',
    },
    {
      key: 'avalanche',
      label: 'Debt Avalanche',
      description: 'Pay off highest interest rates first to save the most money.',
    },
  ];

  return (
    <div className="space-y-6">

      {/* ── Debt inputs ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
        <h2 className="text-lg font-bold text-brand-black mb-6">Your Debts</h2>

        {/* Column headers — desktop only */}
        <div className="hidden md:grid md:grid-cols-[1fr_138px_112px_138px_36px] gap-3 mb-2 px-1">
          {['Debt Name', 'Balance', 'APR (%)', 'Min. Payment', ''].map(h => (
            <span
              key={h}
              className="text-xs font-semibold text-slate-400 uppercase tracking-wide"
            >
              {h}
            </span>
          ))}
        </div>

        <div className="space-y-4 md:space-y-2">
          {debts.map((debt, idx) => (
            <div
              key={debt.id}
              className="p-4 md:p-0 rounded-2xl bg-slate-50 md:bg-transparent border border-slate-100 md:border-0 md:grid md:grid-cols-[1fr_138px_112px_138px_36px] md:gap-3 md:items-center space-y-3 md:space-y-0"
            >
              {/* Name + remove button on mobile */}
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
                {/* Remove button — mobile only */}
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

              {/* Numeric fields */}
              <div className="grid grid-cols-3 gap-3 md:contents">
                <InputField
                  label="Balance"
                  prefix="$"
                  value={debt.balance}
                  placeholder="0"
                  onChange={v => updateDebt(debt.id, 'balance', v)}
                />
                <InputField
                  label="APR (%)"
                  suffix="%"
                  value={debt.apr}
                  placeholder="0.00"
                  step="0.01"
                  max="100"
                  onChange={v => updateDebt(debt.id, 'apr', v)}
                />
                <InputField
                  label="Min. Payment"
                  prefix="$"
                  value={debt.minPayment}
                  placeholder="0"
                  onChange={v => updateDebt(debt.id, 'minPayment', v)}
                />
              </div>

              {/* Remove button — desktop only */}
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

        {/* Extra payment */}
        <div className="mt-8 pt-6 border-t border-slate-100">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
            <div className="flex-1">
              <p className="text-sm font-semibold text-brand-black mb-0.5">
                Extra monthly payment
              </p>
              <p className="text-xs text-slate-500 leading-relaxed">
                Any amount above your minimums you can throw at debt each month.
                The snowball and avalanche strategies use this.
              </p>
            </div>
            <div className="relative w-full sm:w-36 shrink-0">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm pointer-events-none">
                $
              </span>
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
          <h2 className="text-lg font-bold text-brand-black mb-1">Your Results</h2>
          <p className="text-sm text-slate-500 mb-6">
            All three strategies use the same total monthly budget —{' '}
            <span className="font-semibold text-brand-black">
              {formatCurrency(
                parsedDebts.reduce((s, d) => s + d.minPayment, 0) + extraNum
              )}
              /mo
            </span>
            . The difference is only where the extra goes.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {strategies.map(({ key, label, description }) => {
              const r = results[key as Strategy];
              const isBest = key === bestStrategy && key !== 'minimum' && hasValidData;
              const savings =
                key !== 'minimum' && results.minimum.months !== null
                  ? results.minimum.totalInterest - r.totalInterest
                  : 0;

              return (
                <div
                  key={key}
                  className={`relative rounded-2xl p-6 border-2 ${
                    isBest
                      ? 'border-brand-green bg-brand-green-light'
                      : 'border-slate-100 bg-slate-50'
                  }`}
                >
                  {isBest && (
                    <span className="absolute -top-3 left-1/2 -translate-x-1/2 bg-brand-green text-white text-xs font-bold px-3 py-1 rounded-full whitespace-nowrap">
                      Saves the Most
                    </span>
                  )}

                  <h3
                    className={`font-bold mb-1 ${
                      isBest ? 'text-brand-green' : 'text-brand-black'
                    }`}
                  >
                    {label}
                  </h3>
                  <p className="text-xs text-slate-500 mb-5 leading-relaxed">
                    {description}
                  </p>

                  <div className="space-y-4">
                    <div>
                      <p className="text-xs text-slate-400 uppercase tracking-wide mb-1">
                        Time to Payoff
                      </p>
                      <p
                        className={`text-3xl font-bold leading-none ${
                          r.months === null
                            ? 'text-red-400 text-xl'
                            : isBest
                              ? 'text-brand-green'
                              : 'text-brand-black'
                        }`}
                      >
                        {formatDuration(r.months)}
                      </p>
                    </div>

                    {r.months !== null && (
                      <div>
                        <p className="text-xs text-slate-400 uppercase tracking-wide mb-0.5">
                          Debt-Free Date
                        </p>
                        <p className="text-sm font-semibold text-brand-black">
                          {formatPayoffDate(r.months)}
                        </p>
                      </div>
                    )}

                    <div>
                      <p className="text-xs text-slate-400 uppercase tracking-wide mb-0.5">
                        Total Interest Paid
                      </p>
                      <p className="text-sm font-semibold text-brand-black">
                        {formatCurrency(r.totalInterest)}
                      </p>
                    </div>

                    {key !== 'minimum' && savings > 0 && (
                      <div className="pt-3 border-t border-slate-200">
                        <p
                          className={`text-sm font-bold ${
                            isBest ? 'text-brand-green' : 'text-slate-600'
                          }`}
                        >
                          Save {formatCurrency(savings)} vs minimums
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-6 text-xs text-slate-400 leading-relaxed">
            Results are estimates for educational purposes. Actual payoff times may
            vary based on your loan terms, fees, and payment timing.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-4">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
            </svg>
          </div>
          <p className="text-slate-500 text-sm">
            Enter your debt details above to see your payoff plan.
          </p>
        </div>
      )}
    </div>
  );
}

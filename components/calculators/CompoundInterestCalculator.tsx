'use client';

import { useMemo, useState } from 'react';
import Tooltip, { InfoIcon } from '@/components/portal/Tooltip';
import {
  projectCompoundGrowth,
  MAX_YEARS,
  type Compounding,
} from '@/lib/calculators/compound-interest';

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

// ── Subcomponents ─────────────────────────────────────────────────────────────

function InputField({
  label, prefix, suffix, value, placeholder, onChange, tooltip,
}: {
  label: string; prefix?: string; suffix?: string; value: string;
  placeholder: string; onChange: (v: string) => void; tooltip?: string;
}) {
  return (
    <div>
      {tooltip ? (
        <Tooltip content={tooltip} side="top">
          <label className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1 inline-flex items-center gap-1 cursor-default">
            {label} <InfoIcon className="text-gray-300" />
          </label>
        </Tooltip>
      ) : (
        <label className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1 block">
          {label}
        </label>
      )}
      <div className="relative">
        {prefix && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">
            {prefix}
          </span>
        )}
        <input
          type="text"
          inputMode="decimal"
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={e => onChange(e.target.value)}
          className={`w-full py-2.5 rounded-xl border border-gray-200 text-sm text-brand-black placeholder:text-gray-300 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent ${prefix ? 'pl-6 pr-3' : suffix ? 'pl-3 pr-9' : 'px-3'}`}
        />
        {suffix && (
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">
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
      <p className="text-xs text-gray-600 uppercase tracking-wide mb-0.5">{label}</p>
      <p className={`text-sm font-semibold ${highlight ? 'text-brand-green' : 'text-brand-black'}`}>
        {value}
      </p>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function CompoundInterestCalculator() {
  const [principal, setPrincipal] = useState('10000');
  const [monthly, setMonthly] = useState('250');
  const [rate, setRate] = useState('7');
  const [years, setYears] = useState('30');
  const [compounding, setCompounding] = useState<Compounding>('monthly');
  const [showAllYears, setShowAllYears] = useState(false);

  const inputs = useMemo(() => ({
    principal: parseNum(principal),
    monthlyContribution: parseNum(monthly),
    annualRatePct: parseNum(rate),
    years: Math.min(MAX_YEARS, Math.max(0, Math.round(parseNum(years)))),
    compounding,
  }), [principal, monthly, rate, years, compounding]);

  const result = useMemo(() => projectCompoundGrowth(inputs), [inputs]);
  // Same money at typical parking rates — the "why compounding matters" hook.
  const alternatives = useMemo(() => ({
    checking: projectCompoundGrowth({ ...inputs, annualRatePct: 0.45 }),
    hysa: projectCompoundGrowth({ ...inputs, annualRatePct: 4 }),
  }), [inputs]);

  const hasData = inputs.years > 0 && (inputs.principal > 0 || inputs.monthlyContribution > 0);
  const final = result.final;
  const contributedPct = final.balance > 0 ? (final.contributed / final.balance) * 100 : 100;
  const growthPct = 100 - contributedPct;

  const visibleYears = showAllYears || result.byYear.length <= 15
    ? result.byYear
    : result.byYear.filter(p => p.year === 1 || p.year % 5 === 0 || p.year === final.year);

  return (
    <div className="space-y-6">

      {/* ── Inputs ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
        <h2 className="text-lg font-bold text-brand-black mb-6">Your Numbers</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <InputField
            label="Starting amount"
            prefix="$"
            value={principal}
            placeholder="0"
            onChange={setPrincipal}
            tooltip="What you're starting with today. Zero is fine — steady contributions do most of the work anyway."
          />
          <InputField
            label="Monthly contribution"
            prefix="$"
            value={monthly}
            placeholder="0"
            onChange={setMonthly}
            tooltip="What you'll add every month. Consistency beats size: a modest amount every month outperforms occasional large deposits."
          />
          <InputField
            label="Annual return"
            suffix="%"
            value={rate}
            placeholder="7"
            onChange={setRate}
            tooltip="7% is a common long-run assumption for a diversified stock portfolio; high-yield savings pay ~4%; checking pays almost nothing. Returns aren't guaranteed — compare scenarios rather than predicting."
          />
          <InputField
            label="Years"
            suffix="yrs"
            value={years}
            placeholder="30"
            onChange={setYears}
            tooltip="Time is the strongest lever in this whole calculator. Ten extra years usually beats a higher return or bigger contributions."
          />
          <div>
            <Tooltip content="How often interest is added to the balance. Monthly matches most savings and investment accounts; the daily-vs-monthly difference is small." side="top">
              <label htmlFor="ci-compounding" className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1 inline-flex items-center gap-1 cursor-default">
                Compounding <InfoIcon className="text-gray-300" />
              </label>
            </Tooltip>
            <select
              id="ci-compounding"
              value={compounding}
              onChange={e => setCompounding(e.target.value as Compounding)}
              className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm text-brand-black bg-white focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
            >
              <option value="monthly">Monthly</option>
              <option value="daily">Daily</option>
              <option value="annually">Annually</option>
            </select>
          </div>
        </div>
      </div>

      {/* ── Results ── */}
      {hasData ? (
        <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
          <h2 className="text-lg font-bold text-brand-black mb-6">
            After {inputs.years} year{inputs.years === 1 ? '' : 's'}
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-8 items-start">
            <div>
              <p className="text-xs text-gray-600 uppercase tracking-wide mb-1">Projected balance</p>
              <p className="text-4xl lg:text-5xl font-bold text-brand-green leading-none mb-6">
                {formatCurrency(final.balance)}
              </p>

              {/* Contributions vs growth meter */}
              <div className="h-3 rounded-full overflow-hidden flex bg-gray-100 mb-2" role="img"
                aria-label={`${Math.round(contributedPct)}% of the final balance is money you put in; ${Math.round(growthPct)}% is compound growth.`}>
                <div className="h-full bg-brand-green" style={{ width: `${contributedPct}%` }} />
                <div className="h-full bg-brand-gold" style={{ width: `${growthPct}%` }} />
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-brand-green inline-block" />
                  You put in {formatCurrency(final.contributed)} ({Math.round(contributedPct)}%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-brand-gold inline-block" />
                  Compounding added {formatCurrency(final.growth)} ({Math.round(growthPct)}%)
                </span>
              </div>
            </div>

            <div className="space-y-3 md:min-w-44">
              <StatRow label="Total contributed" value={formatCurrency(final.contributed)} />
              <StatRow label="Growth earned" value={formatCurrency(final.growth)} highlight />
              {result.doublingYears !== null && (
                <StatRow
                  label="Money doubles every"
                  value={`~${result.doublingYears < 10 ? result.doublingYears.toFixed(1) : Math.round(result.doublingYears)} yrs`}
                />
              )}
            </div>
          </div>

          {/* Crossover insight — the compounding aha moment */}
          {result.crossoverYear !== null && (
            <div className="bg-brand-cream rounded-xl px-4 py-3 mt-6 text-sm text-gray-600 leading-relaxed">
              Around <span className="font-semibold text-brand-black">year {result.crossoverYear}</span>,
              your money starts earning more each year than you contribute
              ({formatCurrency(inputs.monthlyContribution * 12)}/yr). From there, compounding —
              not your paycheck — is doing most of the work.
            </div>
          )}

          {/* Rate comparison — same money, parked differently */}
          <div className="mt-6">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
              The same money, parked differently
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-4">
                <p className="text-xs text-gray-600 mb-1">Checking account (0.45%)</p>
                <p className="text-lg font-bold text-brand-black">{formatCurrency(alternatives.checking.final.balance)}</p>
              </div>
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-4">
                <p className="text-xs text-gray-600 mb-1">High-yield savings (4%)</p>
                <p className="text-lg font-bold text-brand-black">{formatCurrency(alternatives.hysa.final.balance)}</p>
              </div>
              <div className="rounded-xl border-2 border-brand-green bg-brand-green-light p-4">
                <p className="text-xs text-gray-600 mb-1">Invested at your {inputs.annualRatePct}%</p>
                <p className="text-lg font-bold text-brand-green">{formatCurrency(final.balance)}</p>
              </div>
            </div>
          </div>

          {/* Year-by-year table */}
          {result.byYear.length > 0 && (
            <div className="mt-8">
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Year by year</p>
                {result.byYear.length > 15 && (
                  <button
                    type="button"
                    onClick={() => setShowAllYears(v => !v)}
                    className="text-xs font-semibold text-brand-green hover:text-brand-gold transition-colors"
                  >
                    {showAllYears ? 'Show milestones only' : 'Show every year'}
                  </button>
                )}
              </div>
              <div className="overflow-x-auto rounded-xl border border-gray-100">
                <table className="w-full text-sm text-left">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      {['Year', 'You put in', 'Growth', 'Balance'].map(h => (
                        <th key={h} className="px-4 py-2.5 font-semibold text-xs uppercase tracking-wide whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {visibleYears.map(p => (
                      <tr key={p.year} className={p.year === result.crossoverYear ? 'bg-brand-green-light' : 'bg-white'}>
                        <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">
                          {p.year}{p.year === result.crossoverYear && (
                            <span className="ml-2 text-xs font-semibold text-brand-green">← compounding takes over</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-brand-black whitespace-nowrap">{formatCurrency(p.contributed)}</td>
                        <td className="px-4 py-2.5 text-brand-green font-medium whitespace-nowrap">{formatCurrency(p.growth)}</td>
                        <td className="px-4 py-2.5 font-semibold text-brand-black whitespace-nowrap">{formatCurrency(p.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <p className="mt-6 text-xs text-gray-500 leading-relaxed">
            Results are nominal, pre-tax estimates for educational purposes — no fees, taxes, or
            inflation, and investment returns are not guaranteed.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-4">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
            </svg>
          </div>
          <p className="text-gray-500 text-sm">Enter a starting amount or monthly contribution to see your projection.</p>
        </div>
      )}
    </div>
  );
}

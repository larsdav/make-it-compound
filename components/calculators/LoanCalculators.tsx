'use client';

import React, { useState, useMemo } from 'react';
import Tooltip, { InfoIcon } from '@/components/portal/Tooltip';

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseNum(s: string): number {
  const n = parseFloat(s.replace(/,/g, ''));
  return isNaN(n) || n < 0 ? 0 : n;
}

function fmt(n: number, decimals = 2): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n);
}

function fmtPct(n: number, decimals = 4): string {
  return n.toFixed(decimals) + '%';
}

// ── APR Calculator ────────────────────────────────────────────────────────────
// True APR = annualised effective cost including fees
// Uses Newton-Raphson to solve for r in: PV = sum(CF_t / (1+r)^t)

function solveAPR(
  principal: number,
  fees: number,
  monthlyPayment: number,
  termMonths: number
): number | null {
  if (principal <= 0 || monthlyPayment <= 0 || termMonths <= 0) return null;
  const pv = principal - fees; // net proceeds received by borrower
  if (pv <= 0 || pv >= principal * 2) return null;

  // Use bisection — reliable for any well-formed loan
  let lo = 0.00001; // 0.001% / month
  let hi = 1.0;     // 100% / month (sanity cap)

  const npv = (r: number) => {
    const pow = Math.pow(1 + r, termMonths);
    return pv - monthlyPayment * (pow - 1) / (r * pow);
  };

  if (npv(lo) * npv(hi) > 0) return null; // no root in range

  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) lo = mid; else hi = mid;
    if (hi - lo < 1e-10) break;
  }

  const r = (lo + hi) / 2;
  if (r <= 0) return null;
  return r * 12 * 100; // annualised percentage
}

function AprCalculator() {
  const [principal, setPrincipal] = useState('10000');
  const [fees, setFees] = useState('200');
  const [rate, setRate] = useState('7.5');
  const [term, setTerm] = useState('60');

  const results = useMemo(() => {
    const p = parseNum(principal);
    const f = parseNum(fees);
    const r = parseNum(rate) / 100 / 12;
    const n = parseNum(term);
    if (p <= 0 || n <= 0) return null;

    const monthlyPayment = r > 0
      ? (p * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1)
      : p / n;

    const totalPaid = monthlyPayment * n;
    const totalInterest = totalPaid - p;
    const apr = solveAPR(p, f, monthlyPayment, n);
    const feeImpact = apr !== null ? apr - parseNum(rate) : null;

    return { monthlyPayment, totalPaid, totalInterest, apr, feeImpact };
  }, [principal, fees, rate, term]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field
          label="Loan amount"
          prefix="$"
          value={principal}
          onChange={setPrincipal}
          placeholder="10,000"
          tooltip="The total amount you're borrowing — before any fees are added."
        />
        <Field
          label="Upfront fees"
          prefix="$"
          value={fees}
          onChange={setFees}
          placeholder="0"
          tooltip="Origination fees, closing costs, points, or any other one-time charges rolled into or deducted from your loan. These raise your true APR above the stated rate."
        />
        <Field
          label="Stated interest rate"
          suffix="%"
          value={rate}
          onChange={setRate}
          placeholder="7.5"
          step="0.01"
          max="100"
          tooltip="The nominal annual rate your lender advertises — before fees are factored in. APR will be higher if fees exist."
        />
        <Field
          label="Loan term"
          suffix="months"
          value={term}
          onChange={setTerm}
          placeholder="60"
          tooltip="Total number of months until the loan is paid off. Common terms: 12, 24, 36, 48, 60 months for auto loans; 180 or 360 for mortgages."
        />
      </div>

      {results && (
        <ResultsGrid>
          <ResultCard
            label="Monthly payment"
            value={fmt(results.monthlyPayment)}
            tooltip="Your fixed monthly payment, calculated from the stated rate — not the APR."
          />
          <ResultCard
            label="True APR"
            value={results.apr !== null ? fmtPct(results.apr, 3) : '—'}
            highlight
            tooltip="Annual Percentage Rate — your real cost of borrowing after fees are included. Required by law to be disclosed on most loan offers."
          />
          <ResultCard
            label="Total interest paid"
            value={fmt(results.totalInterest)}
            tooltip="Interest payments over the full loan life, not counting fees."
          />
          <ResultCard
            label="Total cost of loan"
            value={fmt(results.totalPaid + parseNum(fees))}
            tooltip="Everything you pay — principal + interest + fees. Subtract the loan amount to see your true out-of-pocket cost."
          />
          {results.feeImpact !== null && results.feeImpact > 0.001 && (
            <ResultCard
              label="Fee impact on rate"
              value={`+${fmtPct(results.feeImpact, 3)}`}
              tooltip="How much the upfront fees raise your effective rate above the advertised rate. Fees matter most on short-term loans."
              className="sm:col-span-2"
            />
          )}
        </ResultsGrid>
      )}

      <Callout>
        <strong>APR vs interest rate:</strong> The interest rate only reflects the cost of borrowing the principal. APR adds fees, so it&apos;s always ≥ the interest rate. When comparing loan offers, <em>always compare APRs</em> — not the stated rates.
      </Callout>
    </div>
  );
}

// ── APY Calculator ────────────────────────────────────────────────────────────
// APY = (1 + APR/n)^n - 1

const COMPOUND_PERIODS: { label: string; value: number; note: string }[] = [
  { label: 'Daily', value: 365, note: 'Most savings accounts & HYSAs' },
  { label: 'Monthly', value: 12, note: 'Many CDs and money market accounts' },
  { label: 'Quarterly', value: 4, note: 'Some bonds and older CDs' },
  { label: 'Semi-annually', value: 2, note: 'Many US Treasury and corporate bonds' },
  { label: 'Annually', value: 1, note: 'APY = APR when compounded once per year' },
];

function ApyCalculator() {
  const [apr, setApr] = useState('4.5');
  const [periods, setPeriods] = useState(365);
  const [balance, setBalance] = useState('10000');
  const [years, setYears] = useState('1');

  const results = useMemo(() => {
    const r = parseNum(apr) / 100;
    const n = periods;
    const b = parseNum(balance);
    const y = parseNum(years);
    if (r <= 0 || b <= 0 || y <= 0) return null;

    const apy = (Math.pow(1 + r / n, n) - 1) * 100;
    const finalBalance = b * Math.pow(1 + r / n, n * y);
    const interestEarned = finalBalance - b;
    const apyVsApr = apy - r * 100;

    return { apy, finalBalance, interestEarned, apyVsApr };
  }, [apr, periods, balance, years]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field
          label="Annual interest rate (APR)"
          suffix="%"
          value={apr}
          onChange={setApr}
          placeholder="4.5"
          step="0.01"
          max="100"
          tooltip="The stated annual rate before compounding. Banks often advertise this. APY will always be higher (or equal) because of compounding."
        />
        <Field
          label="Starting balance"
          prefix="$"
          value={balance}
          onChange={setBalance}
          placeholder="10,000"
          tooltip="The amount you're depositing or investing. Used to show you the actual dollars earned from compounding."
        />
        <div>
          <Tooltip content="How often interest is added to your balance. More frequent compounding = higher APY for the same APR. Daily compounding is most common for savings accounts." side="top">
            <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1.5 block inline-flex items-center gap-1.5 cursor-default">
              Compounding frequency <InfoIcon className="text-slate-400" />
            </label>
          </Tooltip>
          <div className="grid grid-cols-1 gap-1.5">
            {COMPOUND_PERIODS.map(p => (
              <button
                key={p.value}
                onClick={() => setPeriods(p.value)}
                className={`flex items-center justify-between px-3 py-2 rounded-xl border text-sm transition-colors text-left ${
                  periods === p.value
                    ? 'border-brand-green bg-brand-green-light text-brand-green font-semibold'
                    : 'border-slate-200 text-slate-600 hover:border-slate-300'
                }`}
              >
                <span>{p.label}</span>
                <span className="text-xs text-slate-400">{p.note}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-4">
          <Field
            label="Time horizon"
            suffix="years"
            value={years}
            onChange={setYears}
            placeholder="1"
            step="0.5"
            tooltip="How long the money stays invested or deposited. Compounding's power grows exponentially — 10 years earns far more than 2× what 5 years earns."
          />
          {results && (
            <div className="bg-brand-cream rounded-2xl p-4 space-y-2">
              <div className="flex justify-between items-baseline">
                <Tooltip content="Annual Percentage Yield — your actual return after compounding is factored in. This is what you truly earn." side="top">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide inline-flex items-center gap-1 cursor-default">
                    APY <InfoIcon className="text-slate-400" />
                  </span>
                </Tooltip>
                <span className="text-2xl font-bold text-brand-green">{fmtPct(results.apy, 4)}</span>
              </div>
              {results.apyVsApr > 0.0001 && (
                <p className="text-xs text-slate-500">
                  +{fmtPct(results.apyVsApr, 4)} above stated APR from compounding
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {results && (
        <ResultsGrid>
          <ResultCard
            label={`Balance after ${years} yr${parseNum(years) !== 1 ? 's' : ''}`}
            value={fmt(results.finalBalance)}
            highlight
            tooltip="Your starting balance grown by compounding at this APY."
          />
          <ResultCard
            label="Interest earned"
            value={fmt(results.interestEarned)}
            tooltip="Total interest credited to your account over the full period."
          />
        </ResultsGrid>
      )}

      <Callout>
        <strong>Why APY matters:</strong> Two accounts offering the same APR but different compounding schedules will earn different amounts. A 4.5% APR compounded daily yields 4.603% APY — that gap widens with higher rates and longer horizons.
      </Callout>
    </div>
  );
}

// ── Cost of Debt Calculator ───────────────────────────────────────────────────

type LoanType = 'mortgage' | 'auto' | 'student' | 'personal' | 'credit-card';

const LOAN_PRESETS: { type: LoanType; label: string; rate: string; term: string; icon: string }[] = [
  { type: 'mortgage', label: '30-yr Mortgage', rate: '7.0', term: '360', icon: '🏠' },
  { type: 'auto', label: 'Auto Loan', rate: '7.5', term: '60', icon: '🚗' },
  { type: 'student', label: 'Student Loan', rate: '6.5', term: '120', icon: '🎓' },
  { type: 'personal', label: 'Personal Loan', rate: '12.0', term: '36', icon: '💼' },
  { type: 'credit-card', label: 'Credit Card', rate: '22.99', term: '60', icon: '💳' },
];

function CostOfDebtCalculator() {
  const [amount, setAmount] = useState('25000');
  const [rate, setRate] = useState('7.5');
  const [term, setTerm] = useState('60');
  const [preset, setPreset] = useState<LoanType | null>('auto');

  function applyPreset(p: typeof LOAN_PRESETS[0]) {
    setPreset(p.type);
    setRate(p.rate);
    setTerm(p.term);
  }

  const results = useMemo(() => {
    const p = parseNum(amount);
    const r = parseNum(rate) / 100 / 12;
    const n = parseNum(term);
    if (p <= 0 || n <= 0) return null;

    const monthlyPayment = r > 0
      ? (p * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1)
      : p / n;

    const totalPaid = monthlyPayment * n;
    const totalInterest = totalPaid - p;
    const interestRatio = totalInterest / p;

    // What you could have earned investing that interest at 7% avg market return
    const opportunityCost = (() => {
      let balance = 0;
      for (let i = 0; i < n; i++) {
        const monthlyInterestCharge = balance > 0 ? 0 : 0; // reset each iteration
        balance = (balance + totalInterest / n) * (1 + 0.07 / 12);
      }
      return balance - totalInterest;
    })();

    // Amortisation schedule — first 3 + last payment
    const schedule: { month: number; payment: number; principal: number; interest: number; balance: number }[] = [];
    let bal = p;
    for (let mo = 1; mo <= n; mo++) {
      const interestCharge = bal * r;
      const principalCharge = Math.min(monthlyPayment - interestCharge, bal);
      bal = Math.max(0, bal - principalCharge);
      if (mo <= 3 || mo === n) {
        schedule.push({ month: mo, payment: monthlyPayment, principal: principalCharge, interest: interestCharge, balance: bal });
      }
    }

    return { monthlyPayment, totalPaid, totalInterest, interestRatio, opportunityCost, schedule };
  }, [amount, rate, term]);

  return (
    <div className="space-y-6">
      {/* Presets */}
      <div>
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Quick presets</p>
        <div className="flex flex-wrap gap-2">
          {LOAN_PRESETS.map(p => (
            <button
              key={p.type}
              onClick={() => applyPreset(p)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                preset === p.type
                  ? 'border-brand-green bg-brand-green-light text-brand-green'
                  : 'border-slate-200 text-slate-600 hover:border-slate-300'
              }`}
            >
              {p.icon} {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Field
          label="Loan amount"
          prefix="$"
          value={amount}
          onChange={v => { setAmount(v); setPreset(null); }}
          placeholder="25,000"
          tooltip="The total amount financed. For a car, this is the purchase price minus your down payment."
        />
        <Field
          label="Interest rate (APR)"
          suffix="%"
          value={rate}
          onChange={v => { setRate(v); setPreset(null); }}
          placeholder="7.5"
          step="0.01"
          max="100"
          tooltip="Use the APR from your loan offer, not just the interest rate, so fees are included in the cost calculation."
        />
        <Field
          label="Loan term"
          suffix="months"
          value={term}
          onChange={v => { setTerm(v); setPreset(null); }}
          placeholder="60"
          tooltip="Longer terms mean lower monthly payments but dramatically more interest paid. This calculator shows you exactly how much more."
        />
      </div>

      {results && (
        <>
          <ResultsGrid cols={4}>
            <ResultCard
              label="Monthly payment"
              value={fmt(results.monthlyPayment)}
              tooltip="Your fixed monthly payment amount."
            />
            <ResultCard
              label="Total interest paid"
              value={fmt(results.totalInterest)}
              highlight
              tooltip="The total extra cost of borrowing — interest only, no principal. This is the true price tag of the loan."
            />
            <ResultCard
              label="Total amount paid"
              value={fmt(results.totalPaid)}
              tooltip="Every dollar you'll send to the lender — principal plus all interest."
            />
            <ResultCard
              label="Interest as % of loan"
              value={`${(results.interestRatio * 100).toFixed(1)}%`}
              tooltip="Interest paid as a fraction of what you borrowed. A 60-month auto loan at 7.5% costs about 21 cents of interest for every dollar borrowed."
            />
          </ResultsGrid>

          {/* Opportunity cost callout */}
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5">
            <div className="flex items-start gap-3">
              <span className="text-2xl leading-none mt-0.5">💡</span>
              <div>
                <Tooltip content="If you invested those interest dollars in a broad index fund earning ~7% annually instead of paying them to a lender, this is roughly what they'd grow to over the same period." side="top">
                  <p className="text-sm font-bold text-amber-900 mb-1 inline-flex items-center gap-1.5 cursor-default">
                    Opportunity cost of this debt <InfoIcon className="text-amber-600" />
                  </p>
                </Tooltip>
                <p className="text-sm text-amber-800 leading-relaxed">
                  That {fmt(results.totalInterest, 0)} in interest could have grown to roughly{' '}
                  <span className="font-bold">{fmt(results.totalInterest + results.opportunityCost, 0)}</span>{' '}
                  if invested in a broad index fund at 7%/yr over the same period.
                </p>
              </div>
            </div>
          </div>

          {/* Amortisation preview */}
          <div>
            <Tooltip content="Amortisation shows how each payment is split between paying off principal (reducing what you owe) and paying interest (the lender's fee). Early payments are mostly interest — this is why paying extra early saves so much." side="top">
              <p className="text-sm font-bold text-brand-black mb-3 inline-flex items-center gap-1.5 cursor-default">
                Payment breakdown <InfoIcon className="text-slate-400" />
              </p>
            </Tooltip>
            <div className="overflow-x-auto rounded-xl border border-slate-100">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="text-left px-4 py-2.5 font-semibold text-slate-500 uppercase tracking-wide">Month</th>
                    <th className="text-right px-4 py-2.5 font-semibold text-slate-500 uppercase tracking-wide">Payment</th>
                    <th className="text-right px-4 py-2.5 font-semibold text-slate-500 uppercase tracking-wide">Principal</th>
                    <th className="text-right px-4 py-2.5 font-semibold text-slate-500 uppercase tracking-wide">Interest</th>
                    <th className="text-right px-4 py-2.5 font-semibold text-slate-500 uppercase tracking-wide">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {results.schedule.map((row, i) => (
                    <React.Fragment key={row.month}>
                      {i === 3 && results.schedule.length > 4 && (
                        <tr className="bg-white">
                          <td colSpan={5} className="px-4 py-2 text-slate-400 text-center">· · ·</td>
                        </tr>
                      )}
                      <tr className={`border-b border-slate-50 ${i === results.schedule.length - 1 ? 'bg-brand-green-light/30' : 'bg-white'}`}>
                        <td className="px-4 py-2.5 text-slate-600">{row.month === parseNum(term) ? `${row.month} (final)` : row.month}</td>
                        <td className="px-4 py-2.5 text-right text-slate-700">{fmt(row.payment)}</td>
                        <td className="px-4 py-2.5 text-right text-brand-green font-medium">{fmt(row.principal)}</td>
                        <td className="px-4 py-2.5 text-right text-red-500">{fmt(row.interest)}</td>
                        <td className="px-4 py-2.5 text-right text-slate-700">{fmt(row.balance)}</td>
                      </tr>
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-400 mt-2">Showing first 3 and final payments. Principal column is green; interest is what you pay to borrow.</p>
          </div>
        </>
      )}

      <Callout>
        <strong>The longer the term, the more it costs:</strong> A $25,000 auto loan at 7.5% costs $3,240 in interest over 36 months — but stretch it to 72 months and you pay $6,572. Lower monthly payment, nearly double the total interest.
      </Callout>
    </div>
  );
}

// ── Shared sub-components ─────────────────────────────────────────────────────

function Field({
  label, prefix, suffix, value, onChange, placeholder, step, max, tooltip,
}: {
  label: string; prefix?: string; suffix?: string; value: string;
  onChange: (v: string) => void; placeholder: string;
  step?: string; max?: string; tooltip?: string;
}) {
  const labelEl = (
    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1.5 block inline-flex items-center gap-1.5 cursor-default">
      {label} {tooltip && <InfoIcon className="text-slate-400" />}
    </span>
  );

  return (
    <div>
      {tooltip ? (
        <Tooltip content={tooltip} side="top">{labelEl}</Tooltip>
      ) : labelEl}
      <div className="relative">
        {prefix && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm pointer-events-none">{prefix}</span>
        )}
        <input
          type="number"
          inputMode="decimal"
          min="0"
          max={max}
          step={step ?? 'any'}
          placeholder={placeholder}
          value={value}
          onChange={e => onChange(e.target.value)}
          className={`w-full py-2.5 rounded-xl border border-slate-200 text-sm text-brand-black placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent bg-white ${prefix ? 'pl-6 pr-3' : suffix ? 'pl-3 pr-12' : 'px-3'}`}
        />
        {suffix && (
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm pointer-events-none">{suffix}</span>
        )}
      </div>
    </div>
  );
}

function ResultsGrid({ children, cols = 2 }: { children: React.ReactNode; cols?: number }) {
  return (
    <div className={`grid grid-cols-2 ${cols === 4 ? 'lg:grid-cols-4' : ''} gap-4`}>
      {children}
    </div>
  );
}

function ResultCard({
  label, value, highlight, tooltip, className = '',
}: {
  label: string; value: string; highlight?: boolean; tooltip?: string; className?: string;
}) {
  return (
    <div className={`bg-brand-cream rounded-2xl p-4 ${className}`}>
      {tooltip ? (
        <Tooltip content={tooltip} side="top">
          <p className="text-xs text-slate-500 uppercase tracking-wide mb-1 inline-flex items-center gap-1 cursor-default">
            {label} <InfoIcon className="text-slate-300" />
          </p>
        </Tooltip>
      ) : (
        <p className="text-xs text-slate-500 uppercase tracking-wide mb-1">{label}</p>
      )}
      <p className={`text-xl font-bold ${highlight ? 'text-brand-green' : 'text-brand-black'}`}>
        {value}
      </p>
    </div>
  );
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-white border border-slate-100 rounded-2xl px-5 py-4 text-sm text-slate-600 leading-relaxed">
      {children}
    </div>
  );
}

// ── Tab nav ───────────────────────────────────────────────────────────────────

type Tab = 'apr' | 'apy' | 'cost';

const TABS: { id: Tab; label: string; shortLabel: string; desc: string }[] = [
  {
    id: 'apr',
    label: 'APR Calculator',
    shortLabel: 'APR',
    desc: 'Find your true borrowing cost after fees',
  },
  {
    id: 'apy',
    label: 'APY Calculator',
    shortLabel: 'APY',
    desc: 'See how compounding grows your savings',
  },
  {
    id: 'cost',
    label: 'Cost of Debt',
    shortLabel: 'Cost of Debt',
    desc: 'See the full price tag of any loan',
  },
];

// ── Main export ───────────────────────────────────────────────────────────────

export default function LoanCalculators() {
  const [activeTab, setActiveTab] = useState<Tab>('apr');
  const active = TABS.find(t => t.id === activeTab)!;

  return (
    <div className="space-y-6">
      {/* Tab strip */}
      <div className="bg-white rounded-2xl shadow-sm p-2 flex gap-1">
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 px-4 py-3 rounded-xl text-sm font-semibold transition-colors text-center ${
              activeTab === tab.id
                ? 'bg-brand-green text-white shadow-sm'
                : 'text-slate-500 hover:text-brand-black hover:bg-slate-50'
            }`}
          >
            <span className="sm:hidden">{tab.shortLabel}</span>
            <span className="hidden sm:inline">{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Active tab header */}
      <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
        <div className="mb-6">
          <h2 className="text-lg font-bold text-brand-black">{active.label}</h2>
          <p className="text-sm text-slate-500 mt-0.5">{active.desc}</p>
        </div>

        {activeTab === 'apr' && <AprCalculator />}
        {activeTab === 'apy' && <ApyCalculator />}
        {activeTab === 'cost' && <CostOfDebtCalculator />}
      </div>
    </div>
  );
}

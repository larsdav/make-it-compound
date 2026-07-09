'use client';

import { useState } from 'react';
import { splitFiftyThirtyTwenty } from '@/lib/calculators/fifty-thirty-twenty';

/**
 * Interactive 50/30/20 breakdown for /tools/50-30-20-calculator. All math is
 * client-side (lib/calculators/fifty-thirty-twenty.ts) — nothing entered here
 * is sent or stored anywhere.
 */

function parseNum(s: string): number {
  const n = parseFloat(s.replace(/[$,\s]/g, ''));
  return isNaN(n) || n < 0 ? 0 : n;
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
  }).format(n);
}

interface Bucket {
  key: 'needs' | 'wants' | 'savings';
  label: string;
  pct: string;
  /** Bar segment fill (decorative). */
  barClass: string;
  /** Card accent classes. */
  cardClass: string;
  amountClass: string;
  examples: string;
}

const BUCKETS: Bucket[] = [
  {
    key: 'needs',
    label: 'Needs',
    pct: '50%',
    barClass: 'bg-brand-green',
    cardClass: 'border-brand-green/25 bg-brand-green-light',
    amountClass: 'text-brand-green',
    examples: 'Rent or mortgage, groceries, utilities, insurance, transportation, minimum debt payments.',
  },
  {
    key: 'wants',
    label: 'Wants',
    pct: '30%',
    barClass: 'bg-brand-gold',
    cardClass: 'border-brand-gold/30 bg-warning-soft',
    amountClass: 'text-gold-deep',
    examples: 'Dining out, streaming, hobbies, travel, upgrades — anything you could pause without real hardship.',
  },
  {
    key: 'savings',
    label: 'Savings & Extra Debt',
    pct: '20%',
    barClass: 'bg-pine',
    cardClass: 'border-pine/25 bg-success-soft',
    amountClass: 'text-pine',
    examples: 'Emergency fund, retirement, investing, and every debt payment beyond the minimums.',
  },
];

export default function FiftyThirtyTwentyCalculator() {
  const [income, setIncome] = useState('4500');

  const incomeNum = parseNum(income);
  const split = splitFiftyThirtyTwenty(incomeNum);
  const hasIncome = incomeNum > 0;

  return (
    <div className="space-y-6">
      {/* ── Income input ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
          <div className="flex-1">
            <label
              htmlFor="fifty-thirty-twenty-income"
              className="text-sm font-semibold text-brand-black block mb-0.5"
            >
              Monthly take-home income
            </label>
            <p className="text-xs text-gray-500 leading-relaxed">
              What actually lands in your account after taxes and payroll deductions — not your
              salary. Nothing you type here is saved or sent anywhere.
            </p>
          </div>
          <div className="relative w-full sm:w-44 shrink-0">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">
              $
            </span>
            <input
              id="fifty-thirty-twenty-income"
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={income}
              onChange={(e) => setIncome(e.target.value)}
              className="w-full pl-6 pr-3 py-2.5 rounded-xl border border-gray-200 text-sm text-brand-black placeholder:text-gray-300 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
            />
          </div>
        </div>
      </div>

      {/* ── Results ── */}
      {hasIncome ? (
        <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
          <h2 className="text-lg font-bold text-brand-black mb-5">Your 50/30/20 Breakdown</h2>

          {/* Proportion bar (decorative — the cards carry the numbers) */}
          <div
            className="flex h-3 rounded-full overflow-hidden mb-6"
            role="presentation"
            aria-hidden="true"
          >
            <div className="bg-brand-green" style={{ width: '50%' }} />
            <div className="bg-brand-gold" style={{ width: '30%' }} />
            <div className="bg-pine" style={{ width: '20%' }} />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {BUCKETS.map((b) => (
              <div key={b.key} className={`rounded-2xl p-6 border-2 ${b.cardClass}`}>
                <div className="flex items-baseline justify-between mb-3">
                  <p className="text-sm font-bold text-brand-black">{b.label}</p>
                  <span className="text-xs font-semibold text-gray-600">{b.pct}</span>
                </div>
                <p className={`text-3xl font-bold leading-none mb-1 ${b.amountClass}`}>
                  {formatCurrency(split[b.key])}
                </p>
                <p className="text-xs text-gray-600 mb-4">
                  per month · {formatCurrency(split[b.key] * 12)} per year
                </p>
                <p className="text-xs text-gray-600 leading-relaxed">{b.examples}</p>
              </div>
            ))}
          </div>

          <p className="mt-6 text-xs text-gray-500 leading-relaxed">
            The three buckets always add back up to your income —{' '}
            {formatCurrency(split.needs)} + {formatCurrency(split.wants)} +{' '}
            {formatCurrency(split.savings)} = {formatCurrency(incomeNum)}. Treat the
            percentages as a starting posture, not a rule you pass or fail.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-4">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z"
              />
            </svg>
          </div>
          <p className="text-gray-500 text-sm">
            Enter your monthly take-home income above to see your split.
          </p>
        </div>
      )}
    </div>
  );
}

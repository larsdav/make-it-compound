"use client";

import { brand, lightTokens } from "@/lib/brand";
import { useState } from "react";
import {
  ComposedChart, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  LineChart, Line, Legend, Cell, ReferenceLine,
} from "recharts";

interface CashFlowRow    { month: string; income: number; expense: number; net: number; }
interface CategoryRow    { name: string; icon: string; color: string; total: number; }
interface AvgCatRow      { name: string; icon: string; color: string; avg: number; }
interface SavingsRateRow { month: string; income: number; expense: number; savings: number; rate: number | null; }

interface Props {
  cashFlow:       CashFlowRow[];
  yoyCashFlow?:   CashFlowRow[];
  topCategories:  CategoryRow[];
  trendData:      Record<string, number | string>[];
  top5Cats:       CategoryRow[];
  avgCategories:  AvgCatRow[];
  savingsRate:    SavingsRateRow[];
  /** Blended Σsavings ÷ Σincome across the window — smooths one-off lumps. Null when no income in window. */
  trailingRate?:  number | null;
  /** Count of months with any activity, for the "N-mo avg" label. */
  trailingMonths?: number;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

function fmtTick(cents: number) {
  if (cents >= 100000) return `$${(cents / 100000).toFixed(1)}k`;
  return `$${(cents / 100).toFixed(0)}`;
}

const BRAND_GREEN = brand.evergreen;
const LINE_COLORS = [brand.evergreen, brand.gold, brand.mint, brand.pine, brand.goldLight];

interface TooltipPayloadEntry { name: string; value: number; color?: string; fill?: string; }
function CustomTooltipCents({ active, payload, label }: { active?: boolean; payload?: TooltipPayloadEntry[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white dark:bg-ink-750 border border-stone-200 dark:border-white/5 rounded-xl shadow-lg px-4 py-3 text-sm">
      <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">{label}</p>
      {payload.map((p: TooltipPayloadEntry) => (
        <p key={p.name} style={{ color: p.color ?? p.fill }}>
          {p.name}: {fmt(p.value)}
        </p>
      ))}
    </div>
  );
}

export default function SpendingCharts({ cashFlow, yoyCashFlow, topCategories, trendData, top5Cats, avgCategories, savingsRate, trailingRate = null, trailingMonths = 0 }: Props) {
  const totalSpend = topCategories.reduce((s, c) => s + c.total, 0);
  const [showYoY, setShowYoY] = useState(false);

  // Merge YoY data into cashFlow rows for ComposedChart
  const cashFlowWithYoY = cashFlow.map((m, i) => ({
    ...m,
    yoyExpense: yoyCashFlow?.[i]?.expense ?? null,
    yoyIncome:  yoyCashFlow?.[i]?.income  ?? null,
  }));

  const hasYoyData = !!yoyCashFlow?.some(m => m.income > 0 || m.expense > 0);

  return (
    <div className="space-y-8">

      {/* ── Cash flow bar chart ── */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
        <div className="flex items-center justify-between mb-5">
          <h2
            className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest cursor-help"
            title="Income = sum of all transactions with negative amount_cents (Plaid encodes deposits as negative). Expenses = sum of positive amounts. Both grouped by calendar month from the transaction date. ‘vs. last year’ overlays the same months one year prior."
          >
            Income vs. Expenses · Last 6 months <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 ml-1">ⓘ</span>
          </h2>
          {hasYoyData && (
            <button
              onClick={() => setShowYoY(!showYoY)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${showYoY ? "bg-brand-green/10 text-brand-green" : "bg-stone-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65 hover:bg-stone-200 dark:hover:bg-ink-650"}`}
            >
              {showYoY ? "Hiding" : "vs."} last year
            </button>
          )}
        </div>
        <ResponsiveContainer width="100%" height={240}>
          <ComposedChart data={cashFlowWithYoY} barGap={4} barCategoryGap="30%">
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={brand.offwhite} />
            <XAxis dataKey="month" tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={fmtTick} tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} width={48} />
            <Tooltip content={<CustomTooltipCents />} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="income"  name="Income"   fill={BRAND_GREEN} radius={[4, 4, 0, 0]} />
            <Bar dataKey="expense" name="Expenses" fill={brand.danger}     radius={[4, 4, 0, 0]} />
            {showYoY && <Line dataKey="yoyExpense" name="Expenses (last yr)" stroke={brand.danger} strokeWidth={1.5} strokeDasharray="5 3" dot={false} />}
            {showYoY && <Line dataKey="yoyIncome"  name="Income (last yr)"   stroke={BRAND_GREEN} strokeWidth={1.5} strokeDasharray="5 3" dot={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* ── Top spending categories (this month) ── */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
        <h2
          className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest mb-5 cursor-help"
          title="Sum of expense transactions in the current calendar month, grouped by category and sorted highest first. Income categories (paycheck, refunds) are excluded. Top 10 shown."
        >
          Top spending categories · This month <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 ml-1">ⓘ</span>
        </h2>
        {topCategories.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 text-center py-8">No expense transactions this month.</p>
        ) : (
          <div className="space-y-3">
            {topCategories.map(c => {
              const pct = totalSpend > 0 ? (c.total / totalSpend) * 100 : 0;
              return (
                <div key={c.name}>
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-base">{c.icon}</span>
                      <span className="text-sm font-medium text-brand-black dark:text-ink-50">{c.name}</span>
                    </div>
                    <div className="flex items-center gap-3 text-sm">
                      <span className="text-gray-500 dark:text-ink-50/65">{pct.toFixed(0)}%</span>
                      <span className="font-semibold text-brand-black dark:text-ink-50 w-20 text-right">{fmt(c.total)}</span>
                    </div>
                  </div>
                  <div className="w-full bg-stone-100 dark:bg-ink-750 rounded-full h-2">
                    <div className="h-2 rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: c.color || BRAND_GREEN }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Month-over-month trend (top 5 categories) ── */}
      {top5Cats.length > 0 && (
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
          <h2
            className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest mb-5 cursor-help"
            title="Month-by-month spend for your 5 highest-spending categories (this month's top 5, plotted backward across the last 6 months). Lets you spot which categories are creeping up over time."
          >
            Spending trends · Top categories <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 ml-1">ⓘ</span>
          </h2>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={trendData}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={brand.offwhite} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={fmtTick} tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} width={48} />
              <Tooltip content={<CustomTooltipCents />} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {top5Cats.map((cat, i) => (
                <Line key={cat.name} type="monotone" dataKey={cat.name}
                  stroke={LINE_COLORS[i % LINE_COLORS.length]} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* ── Savings Rate by month ── */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
        <div className="flex items-start justify-between mb-5">
          <h2
            className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest cursor-help"
            title="Headline = blended savings rate across the window (total saved ÷ total earned), which smooths one-off months like a big home repair. Per-month bars show (income − expenses) ÷ income for that month alone. Bands: 20%+ great, 10-19% good, 1-9% low, negative means you spent more than you earned. ‘—’ means no income recorded that month."
          >
            Savings Rate · Last 6 Months <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 ml-1">ⓘ</span>
          </h2>
          <div className="text-right">
            {trailingRate !== null ? (
              <>
                <p className={`text-2xl font-bold ${trailingRate >= 0 ? "text-brand-green" : "text-rose-600"}`}>
                  {trailingRate}%
                </p>
                <p className="text-xs text-gray-500 dark:text-ink-50/65">
                  {trailingMonths > 1 ? `${trailingMonths}-mo avg` : "avg"}
                </p>
                {savingsRate.length > 0 && savingsRate[savingsRate.length - 1]!.rate !== null && (
                  <p className="text-xs text-gray-400 dark:text-ink-50/50 mt-0.5">
                    This Month {savingsRate[savingsRate.length - 1]!.rate}%
                  </p>
                )}
              </>
            ) : savingsRate.length > 0 && savingsRate[savingsRate.length - 1]!.rate !== null && (
              <>
                <p className={`text-2xl font-bold ${(savingsRate[savingsRate.length - 1]!.rate ?? 0) >= 0 ? "text-brand-green" : "text-rose-600"}`}>
                  {savingsRate[savingsRate.length - 1]!.rate}%
                </p>
                <p className="text-xs text-gray-500 dark:text-ink-50/65">This Month</p>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-3 mb-5">
          {savingsRate.map(m => (
            <div key={m.month} className="flex flex-col items-center bg-stone-50 dark:bg-ink-750 rounded-xl px-4 py-2.5 min-w-16">
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-1">{m.month}</p>
              <p className={`text-sm font-bold ${
                m.rate === null ? "text-gray-300 dark:text-ink-50/40" :
                m.rate >= 20 ? "text-brand-green" :
                m.rate >= 0 ? "text-amber-500" : "text-rose-600"
              }`}>
                {m.rate === null ? "—" : `${m.rate}%`}
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
                {m.rate === null ? "No Income" : m.rate >= 20 ? "Great" : m.rate >= 10 ? "Good" : m.rate >= 0 ? "Low" : "Negative"}
              </p>
            </div>
          ))}
        </div>

        {savingsRate.some(m => m.rate !== null) ? (
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={savingsRate} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={brand.offwhite} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={v => `${v}%`} tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} width={40} />
              <ReferenceLine y={0} stroke={lightTokens.borderPrimary} strokeDasharray="4 4" />
              <ReferenceLine y={20} stroke={brand.evergreen} strokeDasharray="3 3" strokeOpacity={0.3} label={{ value: "20% target", position: "insideTopRight", fontSize: 10, fill: brand.evergreen }} />
              {trailingRate !== null && (
                <ReferenceLine y={trailingRate} stroke={brand.gold} strokeWidth={1.5} strokeDasharray="5 3"
                  label={{ value: `${trailingMonths > 1 ? `${trailingMonths}-mo ` : ""}avg ${trailingRate}%`, position: "insideBottomRight", fontSize: 10, fill: brand.gold }} />
              )}
              <Tooltip
                formatter={(val) => [`${val}%`, "Savings Rate"]}
                labelStyle={{ fontWeight: 600, color: brand.ink }}
                contentStyle={{ borderRadius: 12, border: `1px solid ${lightTokens.borderPrimary}`, fontSize: 13 }}
              />
              <Line type="monotone" dataKey="rate" name="Savings Rate"
                stroke={BRAND_GREEN} strokeWidth={2.5}
                dot={{ r: 4, fill: BRAND_GREEN }} activeDot={{ r: 6 }} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 text-center py-8">No income data yet to compute savings rate.</p>
        )}

        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-3">
          Headline is your blended rate across the window (total saved ÷ total earned), so a single big month — a home repair, an annual bill — doesn’t define your whole picture. The gold line marks that average; bars are each month on its own. 20%+ is generally considered healthy.
        </p>
      </div>

      {/* ── Average monthly spend per category ── */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
        <h2
          className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest mb-5 cursor-help"
          title="Total expense per category over the last 6 months, divided by 6 to get the monthly average. Use this to set realistic budget amounts — your actual baseline, not a guess."
        >
          Average monthly spend · Last 6 months <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 ml-1">ⓘ</span>
        </h2>
        {avgCategories.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 text-center py-8">Not enough data yet.</p>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={avgCategories} layout="vertical" barCategoryGap="25%">
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke={brand.offwhite} />
              <XAxis type="number" tickFormatter={fmtTick} tick={{ fontSize: 11, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 11, fill: brand.inkTint60 }} axisLine={false} tickLine={false} />
              <Tooltip content={<CustomTooltipCents />} />
              <Bar dataKey="avg" name="Avg/month" radius={[0, 4, 4, 0]}>
                {avgCategories.map((c, i) => (
                  <Cell key={c.name} fill={c.color || LINE_COLORS[i % LINE_COLORS.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

    </div>
  );
}

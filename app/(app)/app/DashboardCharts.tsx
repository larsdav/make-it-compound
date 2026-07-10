"use client";

import { brand, lightTokens } from "@/lib/brand";
import { useState } from "react";
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer,
} from "recharts";
import Card from "@/components/ui/Card";
import { fmtCentsRound as fmtFull } from "@/lib/format";
import { NetWorthMilestoneBanner } from "@/components/app/NetWorthMilestoneBanner";

interface Props {
  netWorthHistory: { month: string; netWorth: number; assets?: number; debts?: number }[];
  cashFlow: { month: string; income: number; expense: number }[];
  /** Net-worth milestone (round-number ladder + all-time high), computed in
   *  the hero (page.tsx) from the same snapshot data. Rendered here — right
   *  above the net-worth trend chart — rather than up in the hero, so the
   *  three net-worth "lenses" (headline figure, milestone, trend) read as
   *  one cluster instead of three separately-placed surfaces. */
  netWorthMilestone: { key: string; title: string; narrative: string } | null;
  netWorthMilestoneInitiallyDismissed: boolean;
}

function fmt(cents: number) {
  if (Math.abs(cents) >= 100000) return `$${(cents / 100000).toFixed(1)}k`;
  return `$${(cents / 100).toFixed(0)}`;
}

interface TooltipPayloadEntry { name: string; value: number; color?: string; fill?: string; stroke?: string; }
function CustomTooltip({ active, payload, label }: { active?: boolean; payload?: TooltipPayloadEntry[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white dark:bg-ink-750 border border-stone-200 dark:border-white/5 rounded-xl shadow-lg px-4 py-3 text-sm">
      <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">{label}</p>
      {payload.map((p: TooltipPayloadEntry) => (
        <p key={p.name} style={{ color: p.color ?? p.fill ?? p.stroke }}>
          {p.name}: {fmtFull(p.value)}
        </p>
      ))}
    </div>
  );
}

type Period = 6 | 12 | 24;

export default function DashboardCharts({
  netWorthHistory, cashFlow, netWorthMilestone, netWorthMilestoneInitiallyDismissed,
}: Props) {
  const showNetWorth = netWorthHistory.length > 1;
  const hasBreakdown = netWorthHistory.some(s => s.assets !== undefined);
  const hasMilestone = !!netWorthMilestone && !netWorthMilestoneInitiallyDismissed;
  const [breakdown, setBreakdown] = useState(false);
  const [period, setPeriod] = useState<Period>(12);

  if (!showNetWorth && cashFlow.every(m => m.income === 0 && m.expense === 0) && !hasMilestone) return null;

  // Slice to the selected window. History is oldest-first.
  const visibleHistory = netWorthHistory.slice(-period);
  const availablePeriods: Period[] = ([6, 12, 24] as Period[]).filter(p => netWorthHistory.length >= p || p === 6);

  return (
    <div className="space-y-4">
      {/* Net-worth milestone — clustered directly above the net-worth trend
          chart (not up in the hero) so the milestone reads together with
          the trend it's describing. */}
      <NetWorthMilestoneBanner
        milestone={netWorthMilestone}
        initialDismissed={netWorthMilestoneInitiallyDismissed}
      />

      <div className={`grid grid-cols-1 ${showNetWorth ? "lg:grid-cols-2" : ""} gap-6`}>

        {/* Net worth over time */}
        {showNetWorth && (
          <Card bordered className="px-6 py-5">
            <div className="flex items-center justify-between mb-4">
              <p className="font-semibold text-brand-black dark:text-ink-50">Net Worth Over Time</p>
              <div className="flex items-center gap-2">
                {availablePeriods.length > 1 && (
                  <div className="flex rounded-lg overflow-hidden border border-stone-200 dark:border-white/5 text-[11px] font-semibold">
                    {availablePeriods.map(p => (
                      <button
                        key={p}
                        onClick={() => setPeriod(p)}
                        className={`px-2 py-1 transition-colors ${period === p ? "bg-brand-green dark:bg-pine-deep text-white" : "text-gray-500 dark:text-ink-50/65 hover:bg-stone-50 dark:hover:bg-ink-750"}`}
                      >
                        {p}m
                      </button>
                    ))}
                  </div>
                )}
                {hasBreakdown && (
                  <button
                    onClick={() => setBreakdown(b => !b)}
                    className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors px-2 py-1 rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750"
                  >
                    {breakdown ? "Net worth" : "Breakdown"}
                  </button>
                )}
              </div>
            </div>
            <ResponsiveContainer width="100%" height={160}>
              {breakdown ? (
                <AreaChart data={visibleHistory}>
                  <defs>
                    <linearGradient id="assetsGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={brand.evergreen} stopOpacity={0.2} />
                      <stop offset="95%" stopColor={brand.evergreen} stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="debtsGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={brand.danger} stopOpacity={0.2} />
                      <stop offset="95%" stopColor={brand.danger} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={brand.offwhite} />
                  <XAxis dataKey="month" tick={{ fontSize: 10, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={fmt} tick={{ fontSize: 10, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} width={44} />
                  <Tooltip content={<CustomTooltip />} />
                  <Area type="monotone" dataKey="assets" name="Assets" stroke={brand.evergreen} strokeWidth={2} fill="url(#assetsGrad)" dot={false} />
                  <Area type="monotone" dataKey="debts"  name="Debts"  stroke={brand.danger} strokeWidth={2} fill="url(#debtsGrad)"  dot={false} />
                </AreaChart>
              ) : (
                <AreaChart data={visibleHistory}>
                  <defs>
                    <linearGradient id="nwGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={brand.evergreen} stopOpacity={0.15} />
                      <stop offset="95%" stopColor={brand.evergreen} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={brand.offwhite} />
                  <XAxis dataKey="month" tick={{ fontSize: 10, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={fmt} tick={{ fontSize: 10, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} width={44} />
                  <Tooltip content={<CustomTooltip />} />
                  <Area
                    type="monotone" dataKey="netWorth" name="Net Worth"
                    stroke={brand.evergreen} strokeWidth={2}
                    fill="url(#nwGrad)" dot={{ r: 3, fill: brand.evergreen }}
                  />
                </AreaChart>
              )}
            </ResponsiveContainer>
          </Card>
        )}

        {/* Cash flow */}
        <Card bordered className="px-6 py-5">
          <p className="font-semibold text-brand-black dark:text-ink-50 mb-4">Cash Flow · Last 6 Months</p>
          <ResponsiveContainer width="100%" height={160}>
            <BarChart data={cashFlow} barGap={2} barCategoryGap="30%">
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={brand.offwhite} />
              <XAxis dataKey="month" tick={{ fontSize: 10, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={fmt} tick={{ fontSize: 10, fill: lightTokens.textDisabled }} axisLine={false} tickLine={false} width={44} />
              <Tooltip content={<CustomTooltip />} />
              <Bar dataKey="income"  name="Income"   fill={brand.evergreen} radius={[3, 3, 0, 0]} />
              <Bar dataKey="expense" name="Expenses" fill={brand.danger} radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
      </div>
    </div>
  );
}

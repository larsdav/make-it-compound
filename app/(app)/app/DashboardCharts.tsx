"use client";

import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer,
} from "recharts";

interface Props {
  netWorthHistory: { month: string; netWorth: number }[];
  cashFlow: { month: string; income: number; expense: number }[];
}

function fmt(cents: number) {
  if (Math.abs(cents) >= 100000) return `$${(cents / 100000).toFixed(1)}k`;
  return `$${(cents / 100).toFixed(0)}`;
}

function fmtFull(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

interface TooltipPayloadEntry { name: string; value: number; color?: string; fill?: string; stroke?: string; }
function CustomTooltip({ active, payload, label }: { active?: boolean; payload?: TooltipPayloadEntry[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-lg px-4 py-3 text-sm">
      <p className="font-semibold text-brand-black dark:text-white mb-1">{label}</p>
      {payload.map((p: TooltipPayloadEntry) => (
        <p key={p.name} style={{ color: p.color ?? p.fill ?? p.stroke }}>
          {p.name}: {fmtFull(p.value)}
        </p>
      ))}
    </div>
  );
}

export default function DashboardCharts({ netWorthHistory, cashFlow }: Props) {
  const showNetWorth = netWorthHistory.length > 1;

  if (!showNetWorth && cashFlow.every(m => m.income === 0 && m.expense === 0)) return null;

  return (
    <div className={`grid grid-cols-1 ${showNetWorth ? "lg:grid-cols-2" : ""} gap-6`}>

      {/* Net worth over time */}
      {showNetWorth && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
          <p className="font-semibold text-brand-black dark:text-white mb-4">Net worth over time</p>
          <ResponsiveContainer width="100%" height={160}>
            <AreaChart data={netWorthHistory}>
              <defs>
                <linearGradient id="nwGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%"  stopColor="#085041" stopOpacity={0.15} />
                  <stop offset="95%" stopColor="#085041" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f5f5f4" />
              <XAxis dataKey="month" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={fmt} tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={44} />
              <Tooltip content={<CustomTooltip />} />
              <Area
                type="monotone" dataKey="netWorth" name="Net Worth"
                stroke="#085041" strokeWidth={2}
                fill="url(#nwGrad)" dot={{ r: 3, fill: "#085041" }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Cash flow */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-6 py-5">
        <p className="font-semibold text-brand-black dark:text-white mb-4">Cash flow · Last 6 months</p>
        <ResponsiveContainer width="100%" height={160}>
          <BarChart data={cashFlow} barGap={2} barCategoryGap="30%">
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f5f5f4" />
            <XAxis dataKey="month" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={fmt} tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={44} />
            <Tooltip content={<CustomTooltip />} />
            <Bar dataKey="income"  name="Income"   fill="#085041" radius={[3, 3, 0, 0]} />
            <Bar dataKey="expense" name="Expenses" fill="#f87171" radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

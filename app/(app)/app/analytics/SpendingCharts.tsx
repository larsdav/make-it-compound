"use client";

import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  LineChart, Line, Legend, Cell,
} from "recharts";

interface CashFlowRow { month: string; income: number; expense: number; net: number; }
interface CategoryRow  { name: string; icon: string; color: string; total: number; }
interface AvgCatRow    { name: string; icon: string; color: string; avg: number; }

interface Props {
  cashFlow:       CashFlowRow[];
  topCategories:  CategoryRow[];
  trendData:      Record<string, number | string>[];
  top5Cats:       CategoryRow[];
  avgCategories:  AvgCatRow[];
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

function fmtTick(cents: number) {
  if (cents >= 100000) return `$${(cents / 100000).toFixed(1)}k`;
  return `$${(cents / 100).toFixed(0)}`;
}

const BRAND_GREEN = "#085041";
const BRAND_GOLD  = "#EF9F27";

const LINE_COLORS = ["#085041", "#EF9F27", "#3b82f6", "#ec4899", "#8b5cf6"];

function CustomTooltipCents({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white border border-stone-200 rounded-xl shadow-lg px-4 py-3 text-sm">
      <p className="font-semibold text-brand-black mb-1">{label}</p>
      {payload.map((p: any) => (
        <p key={p.name} style={{ color: p.color ?? p.fill }}>
          {p.name}: {fmt(p.value)}
        </p>
      ))}
    </div>
  );
}

export default function SpendingCharts({ cashFlow, topCategories, trendData, top5Cats, avgCategories }: Props) {
  const totalSpend  = topCategories.reduce((s, c) => s + c.total, 0);

  return (
    <div className="space-y-8">

      {/* ── Cash flow bar chart ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-5">Income vs. Expenses · Last 6 months</h2>
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={cashFlow} barGap={4} barCategoryGap="30%">
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f5f5f4" />
            <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={fmtTick} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={48} />
            <Tooltip content={<CustomTooltipCents />} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="income"  name="Income"   fill={BRAND_GREEN} radius={[4, 4, 0, 0]} />
            <Bar dataKey="expense" name="Expenses" fill="#f87171"     radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* ── Top spending categories (this month) ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-5">
          Top spending categories · This month
        </h2>
        {topCategories.length === 0 ? (
          <p className="text-sm text-slate-400 text-center py-8">No expense transactions this month.</p>
        ) : (
          <div className="space-y-3">
            {topCategories.map(c => {
              const pct = totalSpend > 0 ? (c.total / totalSpend) * 100 : 0;
              return (
                <div key={c.name}>
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-base">{c.icon}</span>
                      <span className="text-sm font-medium text-brand-black">{c.name}</span>
                    </div>
                    <div className="flex items-center gap-3 text-sm">
                      <span className="text-slate-400">{pct.toFixed(0)}%</span>
                      <span className="font-semibold text-brand-black w-20 text-right">{fmt(c.total)}</span>
                    </div>
                  </div>
                  <div className="w-full bg-stone-100 rounded-full h-2">
                    <div
                      className="h-2 rounded-full transition-all"
                      style={{ width: `${pct}%`, backgroundColor: c.color || BRAND_GREEN }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Month-over-month trend (top 5 categories) ── */}
      {top5Cats.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm p-6">
          <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-5">
            Spending trends · Top categories
          </h2>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={trendData}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f5f5f4" />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={fmtTick} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={48} />
              <Tooltip content={<CustomTooltipCents />} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {top5Cats.map((cat, i) => (
                <Line
                  key={cat.name}
                  type="monotone"
                  dataKey={cat.name}
                  stroke={LINE_COLORS[i % LINE_COLORS.length]}
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  activeDot={{ r: 5 }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* ── Average monthly spend per category ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest mb-5">
          Average monthly spend · Last 6 months
        </h2>
        {avgCategories.length === 0 ? (
          <p className="text-sm text-slate-400 text-center py-8">Not enough data yet.</p>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={avgCategories} layout="vertical" barCategoryGap="25%">
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f5f5f4" />
              <XAxis type="number" tickFormatter={fmtTick} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
              <YAxis
                type="category" dataKey="name" width={100}
                tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false}
              />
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

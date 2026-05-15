"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { upsertBudgets, deleteBudget } from "@/app/(app)/actions";

type BudgetRow = {
  id: string;
  amount_cents: number;
  category_id: string;
  categories: { id: string; name: string; icon: string; color: string } | null;
};

type Category = {
  id: string;
  name: string;
  icon: string;
  color: string;
  is_income: boolean;
};

interface Props {
  budgets: BudgetRow[];
  allCategories: Category[];
  spendByCat: Record<string, number>;
  month: string; // "2025-05"
  monthStart: string; // "2025-05-01"
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

const GROUPS: { label: string; names: string[] }[] = [
  { label: "Housing",        names: ["Rent / Mortgage", "Utilities", "Internet / Phone"] },
  { label: "Food & Drink",   names: ["Groceries", "Restaurants", "Coffee"] },
  { label: "Transportation", names: ["Gas", "Car Payment", "Rideshare"] },
  { label: "Health",         names: ["Health Insurance", "Pharmacy"] },
  { label: "Shopping",       names: ["Shopping", "Amazon"] },
  { label: "Entertainment",  names: ["Streaming", "Entertainment"] },
  { label: "Personal",       names: ["Gym", "Personal Care"] },
  { label: "Savings",        names: ["Savings Transfer"] },
  { label: "Other",          names: [] },
];

export default function BudgetEditor({ budgets, allCategories, spendByCat, month, monthStart }: Props) {
  const router = useRouter();
  const [editMode, setEditMode] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>(
    Object.fromEntries(budgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [addCatId, setAddCatId] = useState("");
  const [addAmount, setAddAmount] = useState("");

  const budgetedCatIds = new Set(budgets.map(b => b.category_id));
  const unbudgetedCats = allCategories.filter(c => !c.is_income && !budgetedCatIds.has(c.id));

  async function handleSave() {
    setSaving(true); setError("");
    const items = budgets
      .filter(b => amounts[b.category_id] !== undefined)
      .map(b => ({
        category_id: b.category_id,
        month: monthStart,
        amount_cents: Math.round(parseFloat(amounts[b.category_id] || "0") * 100),
      }));
    const result = await upsertBudgets(items);
    setSaving(false);
    if (result.error) { setError(result.error); return; }
    setEditMode(false);
    router.refresh();
  }

  async function handleAddRow() {
    if (!addCatId || !addAmount) return;
    setSaving(true);
    const result = await upsertBudgets([{
      category_id: addCatId,
      month: monthStart,
      amount_cents: Math.round(parseFloat(addAmount) * 100),
    }]);
    setSaving(false);
    if (result.error) { setError(result.error); return; }
    setAddCatId(""); setAddAmount("");
    router.refresh();
  }

  async function handleDelete(id: string) {
    const result = await deleteBudget(id);
    if (result.error) { setError(result.error); return; }
    router.refresh();
  }

  // Build groups
  const byName: Record<string, BudgetRow> = {};
  for (const b of budgets) { if (b.categories?.name) byName[b.categories.name] = b; }
  const assigned = new Set(GROUPS.flatMap(g => g.names));
  const finalGroups = GROUPS.map(g => ({
    label: g.label,
    rows: g.names.map(n => byName[n]).filter(Boolean) as BudgetRow[],
  }));
  finalGroups.find(g => g.label === "Other")!.rows.push(
    ...budgets.filter(b => b.categories && !assigned.has(b.categories.name))
  );

  const totalBudgeted = budgets.reduce((s, b) => s + b.amount_cents, 0);
  const totalSpent    = budgets.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);

  return (
    <div className="space-y-1">
      {error && <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 mb-4">{error}</p>}

      {/* Edit toolbar */}
      <div className="flex justify-end gap-2 mb-4">
        {editMode ? (
          <>
            <button onClick={() => { setEditMode(false); setAmounts(Object.fromEntries(budgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))); }}
              className="px-4 py-2 text-sm text-slate-500 hover:text-brand-black rounded-xl hover:bg-stone-100 transition-colors">
              Cancel
            </button>
            <button onClick={handleSave} disabled={saving}
              className="px-5 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50">
              {saving ? "Saving…" : "Save budget"}
            </button>
          </>
        ) : (
          <button onClick={() => setEditMode(true)}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-brand-green border border-brand-green/30 rounded-xl hover:bg-brand-green/5 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
            Edit budget
          </button>
        )}
      </div>

      {finalGroups.filter(g => g.rows.length > 0).map((group) => {
        const groupBudgeted = group.rows.reduce((s, b) => s + b.amount_cents, 0);
        const groupSpent    = group.rows.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
        return (
          <div key={group.label} className="bg-white rounded-2xl shadow-sm overflow-hidden mb-4">
            <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 border-b border-stone-100">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{group.label}</p>
              <div className="flex items-center gap-3 text-xs text-slate-500">
                <span className="font-semibold text-brand-black">{fmt(groupSpent)}</span>
                <span>of {fmt(groupBudgeted)}</span>
              </div>
            </div>
            <div className="divide-y divide-stone-50">
              {group.rows.map((b) => {
                const cat   = b.categories!;
                const spent = spendByCat[b.category_id] ?? 0;
                const budgetAmt = editMode
                  ? Math.round(parseFloat(amounts[b.category_id] || "0") * 100)
                  : b.amount_cents;
                const left  = budgetAmt - spent;
                const over  = spent > budgetAmt;
                const pct   = budgetAmt > 0 ? Math.min((spent / budgetAmt) * 100, 100) : 0;

                return (
                  <div key={b.id} className="px-6 py-4">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2.5">
                        <span className="text-lg w-6 text-center">{cat.icon}</span>
                        <span className="text-sm font-medium text-brand-black">{cat.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-sm font-semibold ${over ? "text-rose-600" : "text-brand-black"}`}>
                          {fmt(spent)}
                        </span>
                        <span className="text-slate-300 text-sm">/</span>
                        {editMode ? (
                          <div className="relative w-28">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs">$</span>
                            <input
                              type="number" min="0" step="1"
                              value={amounts[b.category_id] ?? ""}
                              onChange={e => setAmounts(p => ({ ...p, [b.category_id]: e.target.value }))}
                              className="w-full pl-5 pr-2 py-1 text-sm text-right border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-green"
                            />
                          </div>
                        ) : (
                          <span className="text-slate-500 text-sm">{fmt(b.amount_cents)}</span>
                        )}
                        {editMode && (
                          <button onClick={() => handleDelete(b.id)} className="p-1 text-slate-300 hover:text-rose-500 transition-colors rounded" title="Remove">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        )}
                      </div>
                    </div>
                    {!editMode && (
                      <>
                        <div className="w-full bg-stone-100 rounded-full h-1.5">
                          <div className={`h-1.5 rounded-full transition-all ${over ? "bg-rose-500" : "bg-brand-green"}`} style={{ width: `${pct}%` }} />
                        </div>
                        <p className={`text-xs mt-1.5 ${over ? "text-rose-500 font-medium" : "text-slate-400"}`}>
                          {over ? `${fmt(Math.abs(left))} over` : `${fmt(left)} left`}
                        </p>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {/* Add category to budget */}
      <div className="bg-white rounded-2xl shadow-sm px-6 py-4">
        <p className="text-xs font-bold text-slate-500 uppercase tracking-widest mb-3">Add category to budget</p>
        <div className="flex gap-3 items-end">
          <div className="flex-1">
            <select
              value={addCatId}
              onChange={e => setAddCatId(e.target.value)}
              className="w-full px-3 py-2 border border-stone-200 rounded-xl text-sm bg-white text-brand-black focus:outline-none focus:ring-2 focus:ring-brand-green"
            >
              <option value="">Select a category…</option>
              {unbudgetedCats.map(c => (
                <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
              ))}
            </select>
          </div>
          <div className="w-32 relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">$</span>
            <input
              type="number" min="0" step="1" placeholder="0"
              value={addAmount}
              onChange={e => setAddAmount(e.target.value)}
              className="w-full pl-7 pr-3 py-2 border border-stone-200 rounded-xl text-sm text-brand-black focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
          </div>
          <button
            onClick={handleAddRow}
            disabled={!addCatId || !addAmount || saving}
            className="px-4 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-40"
          >
            Add
          </button>
        </div>
      </div>
    </div>
  );
}

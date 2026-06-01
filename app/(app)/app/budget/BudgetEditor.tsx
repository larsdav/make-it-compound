"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { upsertBudgets, deleteBudget, copyLastMonthBudget, toggleBudgetRollover, getBudgetCategoryTransactions } from "@/app/(app)/actions";
import Tooltip from "@/components/portal/Tooltip";
import { validateAmount } from "@/lib/form-validation";
import CoverFromCategoryModal from "./CoverFromCategoryModal";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";

type BudgetRow = {
  id: string;
  amount_cents: number;
  category_id: string;
  rollover: boolean;
  /** Carried over from prior month's unspent balance (rollover=true). 0
   *  for fresh budgets or new categories. Displayed as a "+$X carried"
   *  badge on the row. */
  rollover_cents: number;
  categories: { id: string; name: string; icon: string | null; color: string | null; is_income: boolean } | null;
};

type Category = {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  is_income: boolean;
};

interface Props {
  budgets: BudgetRow[];
  incomeBudgets: BudgetRow[];
  allCategories: Category[];
  spendByCat: Record<string, number>;
  prevSpendByCat: Record<string, number>;
  incomeByCat: Record<string, number>;
  totalBudgeted: number;
  totalSpent: number;
  totalIncome: number;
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

export default function BudgetEditor({ budgets, incomeBudgets, allCategories, spendByCat, prevSpendByCat, incomeByCat, totalBudgeted, totalSpent, totalIncome, month, monthStart }: Props) {
  const router = useRouter();
  const [editMode, setEditMode] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>(
    Object.fromEntries(budgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [addCatId, setAddCatId] = useState("");
  const [addAmount, setAddAmount] = useState("");
  // Cover-from-category modal state — open when the user taps "Cover" on
  // an overspent row. Holds the destination row + suggested shortage.
  const [coverTarget, setCoverTarget] = useState<{ row: BudgetRow; shortCents: number; spentCents: number } | null>(null);

  const budgetedCatIds = new Set(budgets.map(b => b.category_id));
  const incomeBudgetedCatIds = new Set(incomeBudgets.map(b => b.category_id));
  const unbudgetedCats = allCategories.filter(c => !c.is_income && !budgetedCatIds.has(c.id));
  const unbudgetedIncomeCats = allCategories.filter(c => c.is_income && !incomeBudgetedCatIds.has(c.id));

  const [incomeEditMode, setIncomeEditMode] = useState(false);
  const [incomeAmounts, setIncomeAmounts] = useState<Record<string, string>>(
    Object.fromEntries(incomeBudgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))
  );
  const [incomeSaving, setIncomeSaving] = useState(false);
  const [addIncomeCatId, setAddIncomeCatId] = useState("");
  const [addIncomeAmount, setAddIncomeAmount] = useState("");
  const [addRowError, setAddRowError] = useState<string | null>(null);
  const [addIncomeRowError, setAddIncomeRowError] = useState<string | null>(null);

  type DrillTxn = { id: string; date: string; name: string; merchant_name: string | null; amount_cents: number };
  const [openDrill, setOpenDrill] = useState<string | null>(null);
  const [drillData, setDrillData] = useState<Record<string, DrillTxn[]>>({});
  const [drillLoading, setDrillLoading] = useState<Record<string, boolean>>({});

  async function toggleDrill(categoryId: string) {
    if (openDrill === categoryId) { setOpenDrill(null); return; }
    setOpenDrill(categoryId);
    if (drillData[categoryId]) return;
    setDrillLoading(p => ({ ...p, [categoryId]: true }));
    const [yr, mo] = (month as string).split("-").map(Number) as [number, number];
    const monthEnd = new Date(yr, mo, 0).toISOString().split("T")[0]!;
    const result = await getBudgetCategoryTransactions(categoryId, monthStart, monthEnd);
    setDrillLoading(p => ({ ...p, [categoryId]: false }));
    setDrillData(p => ({ ...p, [categoryId]: result.data }));
  }

  async function handleSave() {
    setSaving(true); setError("");
    const expenseItems = budgets
      .filter(b => amounts[b.category_id] !== undefined)
      .map(b => ({
        category_id: b.category_id,
        month: monthStart,
        amount_cents: Math.round(parseFloat(amounts[b.category_id] || "0") * 100),
      }));
    const result = await upsertBudgets(expenseItems);
    setSaving(false);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    toast.success("Budget saved");
    setEditMode(false);
    router.refresh();
  }

  async function handleSaveIncome() {
    setIncomeSaving(true);
    const items = incomeBudgets
      .filter(b => incomeAmounts[b.category_id] !== undefined)
      .map(b => ({
        category_id: b.category_id,
        month: monthStart,
        amount_cents: Math.round(parseFloat(incomeAmounts[b.category_id] || "0") * 100),
      }));
    const result = await upsertBudgets(items);
    setIncomeSaving(false);
    if (result.error) { toast.error(result.error); return; }
    toast.success("Income updated");
    setIncomeEditMode(false);
    router.refresh();
  }

  async function handleAddIncomeRow() {
    if (!addIncomeCatId) { setAddIncomeRowError("Please select a category"); return; }
    const amtErr = validateAmount(addIncomeAmount, "Amount", { allowZero: false });
    if (amtErr) { setAddIncomeRowError(amtErr); return; }
    setAddIncomeRowError(null);
    setSaving(true);
    const result = await upsertBudgets([{
      category_id: addIncomeCatId,
      month: monthStart,
      amount_cents: Math.round(parseFloat(addIncomeAmount) * 100),
    }]);
    setSaving(false);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    setAddIncomeCatId(""); setAddIncomeAmount("");
    router.refresh();
  }

  async function handleAddRow() {
    if (!addCatId) { setAddRowError("Please select a category"); return; }
    const amtErr = validateAmount(addAmount, "Amount", { allowZero: false });
    if (amtErr) { setAddRowError(amtErr); return; }
    setAddRowError(null);
    setSaving(true);
    const result = await upsertBudgets([{
      category_id: addCatId,
      month: monthStart,
      amount_cents: Math.round(parseFloat(addAmount) * 100),
    }]);
    setSaving(false);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    setAddCatId(""); setAddAmount("");
    router.refresh();
  }

  async function handleDelete(id: string) {
    const result = await deleteBudget(id);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    router.refresh();
  }

  async function handleToggleRollover(id: string, current: boolean) {
    const result = await toggleBudgetRollover(id, !current);
    if (result?.error) { toast.error(result.error); return; }
    toast.success(current ? "Rollover disabled" : "Rollover enabled");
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

  const remaining = totalBudgeted - totalSpent;
  const unallocated = totalIncome - totalBudgeted;

  const noBudgetsYet = budgets.length === 0 && incomeBudgets.length === 0 && !editMode;

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">{error}</p>}

      {/* First-time empty state. Explains the mental model + offers the two
          fast paths to a working budget: copy last month or build from scratch.
          Hidden in edit mode and once any category is added. */}
      {noBudgetsYet && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-7 text-center">
          <div className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-4 text-2xl" aria-hidden="true">📊</div>
          <p className="text-base font-semibold text-brand-black dark:text-white mb-1">No budget for {new Date(monthStart + "T12:00:00").toLocaleDateString("en-US", { month: "long" })} yet</p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-5 max-w-md mx-auto leading-relaxed">
            Give every dollar a job. Pick a few categories you care about — rent, groceries,
            one fun category — and set a monthly limit. Compound tracks spending against each
            limit automatically.
          </p>
          <button
            onClick={() => setEditMode(true)}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-emerald-800 transition-colors"
          >
            <span className="text-lg leading-none" aria-hidden="true">+</span> Build your first budget
          </button>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-3">
            …or use <span className="font-medium">Copy last month</span> below if you already had one.
          </p>
        </div>
      )}

      {/* Ready to budget banner */}
      {totalIncome > 0 && (
        <div className={`rounded-2xl px-5 py-4 flex items-center justify-between gap-4 ${
          unallocated > 0
            ? "bg-brand-green text-white"
            : unallocated < 0
              ? "bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 text-rose-700 dark:text-rose-400"
              : "bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 text-emerald-700 dark:text-emerald-400"
        }`}>
          <div className="flex items-center gap-3">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
              unallocated > 0 ? "bg-white/20" : unallocated < 0 ? "bg-rose-100 dark:bg-rose-900/30" : "bg-emerald-100 dark:bg-emerald-900/30"
            }`}>
              {unallocated > 0 ? "💰" : unallocated < 0 ? "⚠️" : "✅"}
            </div>
            <div>
              <p className={`text-sm font-bold ${unallocated > 0 ? "text-white" : ""}`}>
                {unallocated > 0
                  ? `${fmt(unallocated)} ready to budget`
                  : unallocated < 0
                    ? `${fmt(Math.abs(unallocated))} over-allocated`
                    : "Every dollar assigned"}
              </p>
              <p className={`text-xs mt-0.5 ${unallocated > 0 ? "text-white/70" : "opacity-70"}`}>
                {unallocated > 0
                  ? "Assign this to categories below so every dollar has a job"
                  : unallocated < 0
                    ? "Your budgeted expenses exceed income — reduce some categories"
                    : `Income ${fmt(totalIncome)} fully allocated across ${budgets.length} categories`}
              </p>
            </div>
          </div>
          <div className={`text-right shrink-0 hidden sm:block`}>
            <p className={`text-xs ${unallocated > 0 ? "text-white/60" : "opacity-60"}`}>Income</p>
            <p className={`text-sm font-semibold ${unallocated > 0 ? "text-white" : ""}`}>{fmt(totalIncome)}</p>
          </div>
        </div>
      )}

      {/* 1. Income section */}
      {(incomeBudgets.length > 0 || unbudgetedIncomeCats.length > 0) && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none overflow-hidden">
          <div className="flex items-center justify-between px-6 py-3.5 bg-emerald-50 dark:bg-emerald-950/30 border-b border-emerald-100 dark:border-emerald-900/40">
            <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-widest">Income</p>
            <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              {!incomeEditMode && (
                <>
                  <span className="font-semibold text-brand-green">
                    {fmt(Object.values(incomeByCat).reduce((s, v) => s + v, 0))}
                  </span>
                  <span>of {fmt(incomeBudgets.reduce((s, b) => s + b.amount_cents, 0))} expected</span>
                </>
              )}
              {incomeBudgets.length > 0 && (
                incomeEditMode ? (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => { setIncomeEditMode(false); setIncomeAmounts(Object.fromEntries(incomeBudgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))); }}
                      className="text-xs text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleSaveIncome}
                      disabled={incomeSaving}
                      className="text-xs font-semibold text-white bg-brand-green px-2.5 py-1 rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50"
                    >
                      {incomeSaving ? "Saving…" : "Save"}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setIncomeEditMode(true)}
                    className="flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:text-emerald-900 dark:hover:text-emerald-300 transition-colors"
                    aria-label="Edit income budgets"
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                    </svg>
                    Edit
                  </button>
                )
              )}
            </div>
          </div>
          <div className="divide-y divide-stone-50 dark:divide-gray-800">
            {incomeBudgets.map(b => {
              const cat = b.categories!;
              const received = incomeByCat[b.category_id] ?? 0;
              const budgetAmt = incomeEditMode
                ? Math.round(parseFloat(incomeAmounts[b.category_id] || "0") * 100)
                : b.amount_cents;
              const pct = budgetAmt > 0 ? Math.min((received / budgetAmt) * 100, 100) : 0;
              return (
                <div key={b.id} className="px-6 py-4">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2.5">
                      <span className="text-lg w-6 text-center">{cat.icon}</span>
                      <span className="text-sm font-medium text-brand-black dark:text-white">{cat.name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-brand-green">{fmt(received)}</span>
                      <span className="text-slate-300 dark:text-slate-600 text-sm">/</span>
                      {incomeEditMode ? (
                        <div className="relative w-28">
                          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs" aria-hidden="true">$</span>
                          <input
                            type="number" min="0" max="999999999" step="1"
                            value={incomeAmounts[b.category_id] ?? ""}
                            onChange={e => setIncomeAmounts(p => ({ ...p, [b.category_id]: e.target.value }))}
                            aria-label={`Budget amount for ${b.categories?.name ?? "income"}`}
                            className="w-full pl-5 pr-2 py-1 text-sm text-right border border-stone-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-green dark:bg-gray-800 dark:text-white"
                          />
                        </div>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400 text-sm">{fmt(b.amount_cents)}</span>
                      )}
                      {incomeEditMode && (
                        <button onClick={() => handleDelete(b.id)} className="p-2 text-slate-300 dark:text-slate-600 hover:text-rose-500 transition-colors rounded min-w-[36px] min-h-[36px] flex items-center justify-center" aria-label={`Remove ${b.categories?.name ?? "income category"} from budget`}>
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                  {!incomeEditMode && (
                    <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-1.5">
                      <div className="h-1.5 rounded-full bg-brand-green transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>
              );
            })}
            {unbudgetedIncomeCats.length > 0 && (
              <div className="px-6 py-4 border-t border-stone-50 dark:border-gray-800">
                <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                  <div className="flex-1">
                    <label htmlFor="add-income-cat-select" className="sr-only">Income category</label>
                    <select id="add-income-cat-select" value={addIncomeCatId} onChange={e => { setAddIncomeCatId(e.target.value); setAddIncomeRowError(null); if (e.target.value) recordRecentCategory(e.target.value); }}
                      aria-describedby={addIncomeRowError ? "add-income-row-err" : undefined}
                      className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green">
                      <option value="">Add income category…</option>
                      <CategoryOptions categories={unbudgetedIncomeCats} />
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <div className="flex-1 sm:w-32 relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm" aria-hidden="true">$</span>
                      <label htmlFor="add-income-amount" className="sr-only">Expected income amount</label>
                      <input id="add-income-amount" type="number" min="0" max="999999999" step="1" placeholder="0" value={addIncomeAmount}
                        onChange={e => { setAddIncomeAmount(e.target.value); setAddIncomeRowError(null); }}
                        aria-describedby={addIncomeRowError ? "add-income-row-err" : undefined}
                        className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-brand-green" />
                    </div>
                    <button onClick={handleAddIncomeRow} disabled={saving}
                      className="px-4 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-40">Add</button>
                  </div>
                </div>
                {addIncomeRowError && <p id="add-income-row-err" className="text-xs text-rose-600 mt-1.5" role="alert">{addIncomeRowError}</p>}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. Overall remaining bar */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-4">
        <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
          <span>{fmt(totalSpent)} of {fmt(totalBudgeted)} spent</span>
          <span className={remaining < 0 ? "text-rose-600 font-semibold" : ""}>
            {remaining < 0 ? `${fmt(Math.abs(remaining))} over budget` : `${fmt(remaining)} remaining`}
          </span>
        </div>
        <div
          className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-2.5"
          role="progressbar"
          aria-label="Overall budget usage"
          aria-valuemin={0}
          aria-valuemax={totalBudgeted}
          aria-valuenow={Math.min(totalSpent, totalBudgeted)}
          aria-valuetext={`${fmt(totalSpent)} of ${fmt(totalBudgeted)} spent`}
        >
          <div
            className={`h-2.5 rounded-full ${totalSpent > totalBudgeted ? "bg-rose-500" : "bg-brand-green"}`}
            style={{ width: `${totalBudgeted > 0 ? Math.min((totalSpent / totalBudgeted) * 100, 100) : 0}%` }}
          />
        </div>
      </div>

      {/* 3. Add category to budget */}
      {unbudgetedCats.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none px-6 py-4">
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest mb-3" id="add-cat-label">Add category to budget</p>
          <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
            <div className="flex-1">
              <label htmlFor="add-cat-select" className="sr-only">Category</label>
              <select id="add-cat-select" value={addCatId} onChange={e => { setAddCatId(e.target.value); setAddRowError(null); if (e.target.value) recordRecentCategory(e.target.value); }}
                aria-describedby={addRowError ? "add-row-err" : undefined}
                className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green">
                <option value="">Select a category…</option>
                <CategoryOptions categories={unbudgetedCats} />
              </select>
            </div>
            <div className="flex gap-2">
              <div className="flex-1 sm:w-32 relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm" aria-hidden="true">$</span>
                <label htmlFor="add-cat-amount" className="sr-only">Budget amount</label>
                <input id="add-cat-amount" type="number" min="0" max="999999999" step="1" placeholder="0" value={addAmount}
                  onChange={e => { setAddAmount(e.target.value); setAddRowError(null); }}
                  aria-describedby={addRowError ? "add-row-err" : undefined}
                  className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-brand-green" />
              </div>
              <button onClick={handleAddRow} disabled={saving}
                className="px-4 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-40">Add</button>
            </div>
          </div>
          {addRowError && <p id="add-row-err" className="text-xs text-rose-600 mt-1.5" role="alert">{addRowError}</p>}
        </div>
      )}

      {/* 4. Edit toolbar */}
      <div className="flex flex-wrap justify-end gap-2">
        {!editMode && budgets.length === 0 && incomeBudgets.length === 0 && (
          <button
            onClick={async () => {
              setSaving(true); setError("");
              const result = await copyLastMonthBudget(monthStart);
              setSaving(false);
              if (result.error) { toast.error(result.error); setError(result.error); }
              else { toast.success("Last month's budget copied"); router.refresh(); }
            }}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-500 dark:text-slate-400 border border-stone-200 dark:border-gray-700 rounded-xl hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            Copy last month
          </button>
        )}
        {editMode ? (
          <>
            <button onClick={() => { setEditMode(false); setAmounts(Object.fromEntries(budgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))); setIncomeAmounts(Object.fromEntries(incomeBudgets.map(b => [b.category_id, (b.amount_cents / 100).toFixed(2)]))); }}
              className="px-4 py-2 text-sm text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white rounded-xl hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors">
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

      {/* 5. Expense category groups */}
      {finalGroups.filter(g => g.rows.length > 0).map((group) => {
        const groupBudgeted = group.rows.reduce((s, b) => s + b.amount_cents, 0);
        const groupSpent    = group.rows.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);
        return (
          <div key={group.label} className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none overflow-hidden">
            <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-gray-800 border-b border-stone-100 dark:border-gray-700">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">{group.label}</p>
              <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-brand-black dark:text-white">{fmt(groupSpent)}</span>
                <span>of {fmt(groupBudgeted)}</span>
              </div>
            </div>
            <div className="divide-y divide-stone-50 dark:divide-gray-800">
              {group.rows.map((b) => {
                const cat   = b.categories!;
                const spent = spendByCat[b.category_id] ?? 0;
                // Carryover from last month is treated as part of the
                // budget envelope this month — increases the headroom
                // before "over" triggers. In edit mode we DON'T factor
                // it in so the user sees the raw value they're editing.
                const baseBudget = editMode
                  ? Math.round(parseFloat(amounts[b.category_id] || "0") * 100)
                  : b.amount_cents;
                const budgetAmt = editMode ? baseBudget : baseBudget + (b.rollover_cents ?? 0);
                const left      = budgetAmt - spent;
                const over      = spent > budgetAmt;
                const pct       = budgetAmt > 0 ? Math.min((spent / budgetAmt) * 100, 100) : 0;
                const prevSpent = prevSpendByCat[b.category_id];
                const delta     = prevSpent !== undefined ? spent - prevSpent : null;
                return (
                  <div key={b.id} className="px-6 py-4">
                    <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="text-lg w-6 text-center shrink-0">{cat.icon}</span>
                        <span className="text-sm font-medium text-brand-black dark:text-white truncate">{cat.name}</span>
                        {/* Show the rollover badge when the row has rollover
                            enabled OR when a credit was actually carried in
                            from last month. The carried credit can exist even
                            if THIS month's row has rollover=0 (e.g. it was
                            re-created via "Copy last month", which doesn't
                            preserve the flag) — so keying solely off
                            `b.rollover` would hide the "+$X carried" badge the
                            hint banner promises. */}
                        {!editMode && (b.rollover || (b.rollover_cents ?? 0) > 0) && (
                          <span
                            className="text-xs font-medium text-brand-green bg-brand-green/10 px-1.5 py-0.5 rounded-md"
                            title={(b.rollover_cents ?? 0) > 0
                              ? `+${fmt(b.rollover_cents ?? 0)} carried from last month`
                              : "Unspent budget rolls forward each month"}
                          >
                            ↻{(b.rollover_cents ?? 0) > 0 ? ` +${fmt(b.rollover_cents ?? 0)} carried` : ""}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-sm font-semibold ${over ? "text-rose-600" : "text-brand-black dark:text-white"}`}>{fmt(spent)}</span>
                        <span className="text-slate-300 dark:text-slate-600 text-sm">/</span>
                        {editMode ? (
                          <div className="relative w-28">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs" aria-hidden="true">$</span>
                            <input type="number" min="0" max="999999999" step="1"
                              value={amounts[b.category_id] ?? ""}
                              onChange={e => setAmounts(p => ({ ...p, [b.category_id]: e.target.value }))}
                              aria-label={`Budget amount for ${b.categories?.name ?? "category"}`}
                              className="w-full pl-5 pr-2 py-1 text-sm text-right border border-stone-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-green dark:bg-gray-800 dark:text-white" />
                          </div>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400 text-sm">{fmt(b.amount_cents)}</span>
                        )}
                        {editMode && (
                          <>
                            <Tooltip content="Rollover: unspent budget carries forward to next month" side="top">
                            <button
                              onClick={() => handleToggleRollover(b.id, b.rollover)}
                              title={b.rollover ? "Rollover on — click to disable" : "Rollover off — click to enable"}
                              className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md text-xs font-medium transition-colors ${
                                b.rollover
                                  ? "bg-brand-green/10 text-brand-green border border-brand-green/30"
                                  : "text-slate-300 dark:text-slate-600 hover:text-slate-500 dark:hover:text-slate-400"
                              }`}
                            >
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                              </svg>
                              {b.rollover ? "Rollover" : ""}
                            </button>
                            </Tooltip>
                            <button onClick={() => handleDelete(b.id)} className="p-2 text-slate-300 dark:text-slate-600 hover:text-rose-500 transition-colors rounded min-w-[36px] min-h-[36px] flex items-center justify-center" title="Remove" aria-label={`Remove ${b.categories?.name ?? "category"} from budget`}>
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                              </svg>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {!editMode && (
                      <>
                        <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-1.5">
                          <div className={`h-1.5 rounded-full transition-all ${over ? "bg-rose-500" : "bg-brand-green"}`} style={{ width: `${pct}%` }} />
                        </div>
                        <div className="flex items-center justify-between mt-1.5">
                          <div className="flex items-center gap-2">
                            <p className={`text-xs ${over ? "text-rose-500 font-medium" : "text-slate-500 dark:text-slate-400"}`}>
                              {over ? `${fmt(Math.abs(left))} over` : `${fmt(left)} left`}
                            </p>
                            {over && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setCoverTarget({ row: b, shortCents: Math.abs(left), spentCents: spent })}
                                  className="text-xs font-semibold text-brand-green hover:text-emerald-800 underline-offset-2 hover:underline transition-colors"
                                >
                                  Cover →
                                </button>
                                <button
                                  type="button"
                                  onClick={() => toggleDrill(b.category_id)}
                                  className="text-xs text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white underline-offset-2 hover:underline transition-colors"
                                >
                                  {openDrill === b.category_id ? "Hide" : "See why"}
                                </button>
                              </>
                            )}
                          </div>
                          {delta !== null && (
                            <p className={`text-xs ${delta === 0 ? "text-slate-500 dark:text-slate-400" : delta > 0 ? "text-rose-400" : "text-emerald-500"}`}>
                              {delta === 0
                                ? "same as last mo"
                                : `${delta > 0 ? "+" : ""}${fmt(Math.abs(delta))} vs last mo`}
                            </p>
                          )}
                        </div>

                        {/* Drill-down: transactions that drove the overspend */}
                        {openDrill === b.category_id && (
                          <div className="mt-3 pt-3 border-t border-stone-100 dark:border-gray-700">
                            {drillLoading[b.category_id] ? (
                              <p className="text-xs text-slate-500 dark:text-slate-400 py-1">Loading transactions…</p>
                            ) : (drillData[b.category_id] ?? []).length === 0 ? (
                              <p className="text-xs text-slate-500 dark:text-slate-400 py-1">No transactions found.</p>
                            ) : (
                              <div className="space-y-0.5">
                                {(drillData[b.category_id] ?? []).map(t => (
                                  <div key={t.id} className="flex items-center justify-between py-1.5 gap-3">
                                    <div className="flex-1 min-w-0">
                                      <p className="text-xs font-medium text-brand-black dark:text-white truncate">
                                        {t.merchant_name ?? t.name}
                                      </p>
                                      <p className="text-[10px] text-slate-500 dark:text-slate-400">{t.date}</p>
                                    </div>
                                    <p className="text-xs font-semibold text-rose-500 shrink-0 tabular-nums">{fmt(t.amount_cents)}</p>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {coverTarget && (
        <CoverFromCategoryModal
          open
          onClose={() => setCoverTarget(null)}
          toRow={coverTarget.row}
          // Candidates: every other expense budget row this month with > 0
          // budgeted. Exclude the destination itself + income rows.
          fromCandidates={budgets.filter(
            (b) => b.category_id !== coverTarget.row.category_id
              && b.amount_cents > 0
              && !b.categories?.is_income,
          )}
          defaultShortCents={coverTarget.shortCents}
          toSpentCents={coverTarget.spentCents}
          month={monthStart}
        />
      )}
    </div>
  );
}

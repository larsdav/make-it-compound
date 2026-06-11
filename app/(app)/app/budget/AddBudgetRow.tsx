"use client";

import { useState } from "react";
import { validateAmount } from "@/lib/form-validation";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";

type Cat = { id: string; name: string; icon: string | null; color: string | null; is_income: boolean };

interface Props {
  categories: Cat[];
  /** Prefix for the input ids/aria wiring — must be unique per instance
   *  (e.g. "add-cat-row" vs "add-income-row"). */
  idPrefix: string;
  /** sr-only label for the category <select>. */
  categoryLabel: string;
  /** First (empty) option text, e.g. "Select a category…". */
  categoryPlaceholder: string;
  /** sr-only label for the amount input. */
  amountLabel: string;
  /** Disable the Add button while a parent-level save is in flight. */
  disabled?: boolean;
  /** Persist the new row. Return an error string to surface inline, or
   *  null/void on success (the component resets its own fields). */
  onAdd: (categoryId: string, amountCents: number) => Promise<string | null | void>;
}

/**
 * One "add a category to the budget" row — a category picker + dollar input +
 * Add button, with inline validation. Shared by the income and expense
 * sections so the two add-row forms can't drift apart. Owns its own field +
 * error + busy state; the parent only supplies the category list and an
 * `onAdd` persister.
 */
export default function AddBudgetRow({
  categories,
  idPrefix,
  categoryLabel,
  categoryPlaceholder,
  amountLabel,
  disabled,
  onAdd,
}: Props) {
  const [catId, setCatId] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectId = `${idPrefix}-select`;
  const amountId = `${idPrefix}-amount`;
  const errId = `${idPrefix}-err`;

  async function handle() {
    if (!catId) { setError("Please select a category"); return; }
    const amtErr = validateAmount(amount, "Amount", { allowZero: false });
    if (amtErr) { setError(amtErr); return; }
    setError(null);
    setBusy(true);
    let result: string | null | void;
    try {
      result = await onAdd(catId, Math.round(parseFloat(amount) * 100));
    } catch {
      // onAdd threw (server action / fetch rejected) — reset busy so the Add
      // button doesn't stay stuck disabled.
      setError("Couldn't reach the server. Check your connection and try again.");
      setBusy(false);
      return;
    }
    setBusy(false);
    if (result) { setError(result); return; }
    setCatId(""); setAmount("");
  }

  return (
    <div>
      <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
        <div className="flex-1">
          <label htmlFor={selectId} className="sr-only">{categoryLabel}</label>
          <select id={selectId} value={catId}
            onChange={e => { setCatId(e.target.value); setError(null); if (e.target.value) recordRecentCategory(e.target.value); }}
            aria-describedby={error ? errId : undefined}
            className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green">
            <option value="">{categoryPlaceholder}</option>
            <CategoryOptions categories={categories} />
          </select>
        </div>
        <div className="flex gap-2">
          <div className="flex-1 sm:w-32 relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <label htmlFor={amountId} className="sr-only">{amountLabel}</label>
            <input id={amountId} type="text" inputMode="decimal" placeholder="0" value={amount}
              onChange={e => { setAmount(e.target.value); setError(null); }}
              aria-describedby={error ? errId : undefined}
              className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green" />
          </div>
          <button onClick={handle} disabled={busy || disabled}
            className="px-4 py-2 text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-40">Add</button>
        </div>
      </div>
      {error && <p id={errId} className="text-xs text-rose-600 mt-1.5" role="alert">{error}</p>}
    </div>
  );
}

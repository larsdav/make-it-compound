"use client";

import { useId, useState } from "react";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import CurrencyInput from "@/components/ui/CurrencyInput";
import Button from "@/components/ui/Button";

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
 *
 * Uses `<CurrencyInput>` (cents-internal, formatted display) for the amount
 * field so the user sees "1,200.00" not a bare string.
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
  const reactId = useId();
  const [catId, setCatId] = useState("");
  // Amount stored as integer cents (null = empty).
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectId = `${idPrefix}-select`;
  const amountId = `${reactId}-amount`;
  const errId = `${idPrefix}-err`;

  async function handle() {
    if (!catId) { setError("Please select a category"); return; }
    if (!amountCents || amountCents <= 0) { setError("Please enter an amount greater than $0"); return; }
    setError(null);
    setBusy(true);
    let result: string | null | void;
    try {
      result = await onAdd(catId, amountCents);
    } catch {
      // onAdd threw (server action / fetch rejected) — reset busy so the Add
      // button doesn't stay stuck disabled.
      setError("Couldn't reach the server. Check your connection and try again.");
      setBusy(false);
      return;
    }
    setBusy(false);
    if (result) { setError(result); return; }
    setCatId("");
    setAmountCents(null);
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
        <div className="flex gap-2 sm:items-end">
          <div className="flex-1 sm:w-36">
            <label htmlFor={amountId} className="sr-only">{amountLabel}</label>
            <CurrencyInput
              id={amountId}
              valueCents={amountCents}
              onChangeCents={(c) => { setAmountCents(c); setError(null); }}
              placeholder="0.00"
              aria-describedby={error ? errId : undefined}
              disabled={busy || disabled}
            />
          </div>
          <div className="pb-0.5">
            <Button variant="primary" size="sm" onClick={handle} disabled={busy || disabled}>Add</Button>
          </div>
        </div>
      </div>
      {error && <p id={errId} className="text-xs text-rose-600 mt-1.5" role="alert">{error}</p>}
    </div>
  );
}

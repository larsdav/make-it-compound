"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { updateProfile } from "@/app/(app)/actions";
import { validateRequired, validateHouseholdSize, validateAmount, hasErrors } from "@/lib/form-validation";

interface Props {
  fullName: string | null;
  householdSize: number | null;
  monthlyIncomeCents: number | null;
  monthlyPretaxContributionsCents: number | null;
  email: string;
}

type FieldErrors = {
  full_name: string | null;
  household_size: string | null;
  monthly_income: string | null;
  monthly_pretax_contributions: string | null;
};

const inputCls = "w-full px-4 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-gray-800";
const inputErrCls = "w-full px-4 py-2.5 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-rose-400 bg-white dark:bg-gray-800";
const labelCls = "block text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1.5";
const errCls = "text-xs text-rose-600 mt-1";

export default function SettingsForm({ fullName, householdSize, monthlyIncomeCents, monthlyPretaxContributionsCents }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [serverError, setServerError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({ full_name: null, household_size: null, monthly_income: null, monthly_pretax_contributions: null });

  const [fullNameVal, setFullNameVal] = useState(fullName ?? "");
  const [householdVal, setHouseholdVal] = useState(householdSize ? String(householdSize) : "");
  const [incomeVal, setIncomeVal] = useState(monthlyIncomeCents ? (monthlyIncomeCents / 100).toFixed(2) : "");
  const [pretaxVal, setPretaxVal] = useState(monthlyPretaxContributionsCents ? (monthlyPretaxContributionsCents / 100).toFixed(2) : "");

  function validate(): FieldErrors {
    return {
      full_name: validateRequired(fullNameVal, "Full name"),
      household_size: validateHouseholdSize(householdVal),
      monthly_income: incomeVal.trim() ? validateAmount(incomeVal, "Monthly income", { allowZero: true }) : null,
      monthly_pretax_contributions: pretaxVal.trim() ? validateAmount(pretaxVal, "Pre-tax contributions", { allowZero: true }) : null,
    };
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const errors = validate();
    setFieldErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true);
    setSaved(false);
    setServerError("");
    const result = await updateProfile({
      full_name: fullNameVal,
      household_size: householdVal,
      monthly_income: incomeVal,
      monthly_pretax_contributions: pretaxVal,
    });
    setSaving(false);
    if (result.error) {
      // If the server flagged specific fields (defense-in-depth — the client
      // already validated), surface those inline; otherwise show the top-level
      // banner.
      if ("fieldErrors" in result && result.fieldErrors) {
        setFieldErrors((prev) => ({ ...prev, ...result.fieldErrors }));
      }
      toast.error(result.error);
      setServerError(result.error);
      return;
    }
    toast.success("Profile saved");
    setSaved(true);
    router.refresh();
    setTimeout(() => setSaved(false), 3000);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate aria-label="Profile settings">
      <div>
        <label htmlFor="sf-full-name" className={labelCls}>Full name</label>
        <input
          id="sf-full-name"
          name="full_name"
          type="text"
          value={fullNameVal}
          onChange={e => { setFullNameVal(e.target.value); setFieldErrors(f => ({ ...f, full_name: null })); }}
          placeholder="Jane Smith"
          maxLength={100}
          autoComplete="name"
          aria-required="true"
          aria-describedby={fieldErrors.full_name ? "sf-full-name-err" : undefined}
          aria-invalid={!!fieldErrors.full_name}
          className={fieldErrors.full_name ? inputErrCls : inputCls}
        />
        {fieldErrors.full_name && <p id="sf-full-name-err" className={errCls} role="alert">{fieldErrors.full_name}</p>}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="sf-household" className={labelCls}>Household size</label>
          <input
            id="sf-household"
            name="household_size"
            type="number"
            value={householdVal}
            onChange={e => { setHouseholdVal(e.target.value); setFieldErrors(f => ({ ...f, household_size: null })); }}
            min="1"
            max="20"
            step="1"
            placeholder="2"
            aria-describedby={fieldErrors.household_size ? "sf-household-err" : undefined}
            aria-invalid={!!fieldErrors.household_size}
            className={fieldErrors.household_size ? inputErrCls : inputCls}
          />
          {fieldErrors.household_size && <p id="sf-household-err" className={errCls} role="alert">{fieldErrors.household_size}</p>}
        </div>
        <div>
          <label htmlFor="sf-income" className={labelCls}>Monthly take-home income</label>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" aria-hidden="true">$</span>
            <input
              id="sf-income"
              name="monthly_income"
              type="number"
              value={incomeVal}
              onChange={e => { setIncomeVal(e.target.value); setFieldErrors(f => ({ ...f, monthly_income: null })); }}
              min="0"
              max="999999999"
              step="0.01"
              placeholder="5000.00"
              aria-describedby={fieldErrors.monthly_income ? "sf-income-err" : "sf-income-hint"}
              aria-invalid={!!fieldErrors.monthly_income}
              className={`${fieldErrors.monthly_income ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          <p id="sf-income-hint" className="text-xs text-slate-400 mt-1">After taxes, optional</p>
          {fieldErrors.monthly_income && <p id="sf-income-err" className={errCls} role="alert">{fieldErrors.monthly_income}</p>}
        </div>
        <div>
          <label htmlFor="sf-pretax" className={labelCls}>Pre-tax monthly saving</label>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" aria-hidden="true">$</span>
            <input
              id="sf-pretax"
              name="monthly_pretax_contributions"
              type="number"
              value={pretaxVal}
              onChange={e => { setPretaxVal(e.target.value); setFieldErrors(f => ({ ...f, monthly_pretax_contributions: null })); }}
              min="0"
              max="999999999"
              step="0.01"
              placeholder="1500.00"
              aria-describedby={fieldErrors.monthly_pretax_contributions ? "sf-pretax-err" : "sf-pretax-hint"}
              aria-invalid={!!fieldErrors.monthly_pretax_contributions}
              className={`${fieldErrors.monthly_pretax_contributions ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          <p id="sf-pretax-hint" className="text-xs text-slate-400 mt-1">401(k), HSA &amp; employer match — added to your FI savings pace, optional</p>
          {fieldErrors.monthly_pretax_contributions && <p id="sf-pretax-err" className={errCls} role="alert">{fieldErrors.monthly_pretax_contributions}</p>}
        </div>
      </div>

      {serverError && (
        <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3" role="alert">
          {serverError}
        </p>
      )}

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          aria-disabled={saving}
          className="bg-brand-green text-white font-semibold text-sm px-6 py-2.5 rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
        {saved && (
          <span className="text-sm text-brand-green font-medium" role="status" aria-live="polite">
            Saved!
          </span>
        )}
      </div>
    </form>
  );
}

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
  pretax401kCents: number | null;
  pretaxMatchCents: number | null;
  pretaxHsaCents: number | null;
  grossIncomeCents: number | null;
  email: string;
}

type FieldErrors = {
  full_name: string | null;
  household_size: string | null;
  monthly_income: string | null;
  pretax_401k: string | null;
  pretax_match: string | null;
  pretax_hsa: string | null;
  gross_income: string | null;
};

const NO_ERRORS: FieldErrors = {
  full_name: null, household_size: null, monthly_income: null,
  pretax_401k: null, pretax_match: null, pretax_hsa: null, gross_income: null,
};

const inputCls = "w-full px-4 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-ink-750";
const inputErrCls = "w-full px-4 py-2.5 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 focus:outline-none focus:ring-2 focus:ring-rose-400 bg-white dark:bg-ink-750";
const labelCls = "block text-xs font-semibold text-gray-600 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const errCls = "text-xs text-rose-600 mt-1";

function centsToStr(c: number | null): string {
  return c ? (c / 100).toFixed(2) : "";
}

export default function SettingsForm({
  fullName, householdSize, monthlyIncomeCents,
  pretax401kCents, pretaxMatchCents, pretaxHsaCents, grossIncomeCents,
}: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [serverError, setServerError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(NO_ERRORS);

  const [fullNameVal, setFullNameVal] = useState(fullName ?? "");
  const [householdVal, setHouseholdVal] = useState(householdSize ? String(householdSize) : "");
  const [incomeVal, setIncomeVal] = useState(centsToStr(monthlyIncomeCents));
  const [k401Val, setK401Val] = useState(centsToStr(pretax401kCents));
  const [matchVal, setMatchVal] = useState(centsToStr(pretaxMatchCents));
  const [hsaVal, setHsaVal] = useState(centsToStr(pretaxHsaCents));
  const [grossVal, setGrossVal] = useState(centsToStr(grossIncomeCents));

  function clearErr(k: keyof FieldErrors) {
    setFieldErrors((f) => ({ ...f, [k]: null }));
  }
  function optAmount(v: string, label: string): string | null {
    return v.trim() ? validateAmount(v, label, { allowZero: true }) : null;
  }

  function validate(): FieldErrors {
    return {
      full_name: validateRequired(fullNameVal, "Full name"),
      household_size: validateHouseholdSize(householdVal),
      monthly_income: optAmount(incomeVal, "Monthly income"),
      pretax_401k: optAmount(k401Val, "401(k) contribution"),
      pretax_match: optAmount(matchVal, "Employer match"),
      pretax_hsa: optAmount(hsaVal, "HSA contribution"),
      gross_income: optAmount(grossVal, "Gross income"),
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
    let result: Awaited<ReturnType<typeof updateProfile>>;
    try {
      result = await updateProfile({
        full_name: fullNameVal,
        household_size: householdVal,
        monthly_income: incomeVal,
        pretax_401k: k401Val,
        pretax_match: matchVal,
        pretax_hsa: hsaVal,
        gross_income: grossVal,
      });
    } catch {
      // Server action threw (dropped connection / aborted RPC) — clear saving
      // so the button isn't stuck on "Saving…".
      setSaving(false);
      const msg = "Couldn't reach the server. Check your connection and try again.";
      toast.error(msg);
      setServerError(msg);
      return;
    }
    setSaving(false);
    if (result.error) {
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
        <label htmlFor="sf-full-name" className={labelCls}>Full Name</label>
        <input
          id="sf-full-name"
          name="full_name"
          type="text"
          value={fullNameVal}
          onChange={e => { setFullNameVal(e.target.value); clearErr("full_name"); }}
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
          <label htmlFor="sf-household" className={labelCls}>Household Size</label>
          <input
            id="sf-household"
            name="household_size"
            type="number"
            value={householdVal}
            onChange={e => { setHouseholdVal(e.target.value); clearErr("household_size"); }}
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
          <label htmlFor="sf-income" className={labelCls}>Monthly Take-Home Income</label>
          <MoneyInput
            id="sf-income"
            name="monthly_income"
            value={incomeVal}
            onChange={(v) => { setIncomeVal(v); clearErr("monthly_income"); }}
            placeholder="5000.00"
            error={fieldErrors.monthly_income}
            hintId="sf-income-hint"
            hint="After taxes, optional"
          />
        </div>
      </div>

      {/* ── Complete your paycheck ──────────────────────────────────────────
          Pre-paycheck saving (401k / match / HSA) never lands in your bank, so
          a cash-flow-only view misses it. Add it here to see your REAL savings
          rate + a sharper financial-independence date. */}
      <fieldset className="rounded-2xl border border-stone-200 dark:border-white/5 p-4 sm:p-5">
        <legend className="px-2 text-xs font-bold uppercase tracking-widest text-brand-gold">
          Complete Your Paycheck
        </legend>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">
          Grab your latest paystub — these pre-tax amounts never hit your bank account, so we
          can&apos;t see them automatically. Adding them reveals your true savings rate and a
          sharper path to financial independence. All optional, monthly.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="sf-401k" className={labelCls}>401(k) / 403(b)</label>
            <MoneyInput
              id="sf-401k"
              name="pretax_401k"
              value={k401Val}
              onChange={(v) => { setK401Val(v); clearErr("pretax_401k"); }}
              placeholder="600.00"
              error={fieldErrors.pretax_401k}
              hintId="sf-401k-hint"
              hint="Your contribution per month"
            />
          </div>
          <div>
            <label htmlFor="sf-match" className={labelCls}>Employer Match</label>
            <MoneyInput
              id="sf-match"
              name="pretax_match"
              value={matchVal}
              onChange={(v) => { setMatchVal(v); clearErr("pretax_match"); }}
              placeholder="300.00"
              error={fieldErrors.pretax_match}
              hintId="sf-match-hint"
              hint="Free money your employer adds"
            />
          </div>
          <div>
            <label htmlFor="sf-hsa" className={labelCls}>HSA</label>
            <MoneyInput
              id="sf-hsa"
              name="pretax_hsa"
              value={hsaVal}
              onChange={(v) => { setHsaVal(v); clearErr("pretax_hsa"); }}
              placeholder="200.00"
              error={fieldErrors.pretax_hsa}
              hintId="sf-hsa-hint"
              hint="Payroll HSA contributions"
            />
          </div>
          <div>
            <label htmlFor="sf-gross" className={labelCls}>Gross Monthly Income</label>
            <MoneyInput
              id="sf-gross"
              name="gross_income"
              value={grossVal}
              onChange={(v) => { setGrossVal(v); clearErr("gross_income"); }}
              placeholder="7500.00"
              error={fieldErrors.gross_income}
              hintId="sf-gross-hint"
              hint="Before taxes — optional"
            />
          </div>
        </div>
      </fieldset>

      {serverError && (
        <p className="text-sm text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-4 py-3" role="alert">
          {serverError}
        </p>
      )}

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          aria-disabled={saving}
          className="bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm px-6 py-2.5 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save Changes"}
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

/** A `$`-prefixed numeric money input with inline error + hint wiring. */
function MoneyInput({
  id, name, value, onChange, placeholder, error, hint, hintId,
}: {
  id: string;
  name: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  error: string | null;
  hint: string;
  hintId: string;
}) {
  return (
    <>
      <div className="relative">
        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
        <input
          id={id}
          name={name}
          type="text"
          inputMode="decimal"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          aria-describedby={error ? `${id}-err` : hintId}
          aria-invalid={!!error}
          className={`${error ? inputErrCls : inputCls} pl-7`}
        />
      </div>
      <p id={hintId} className="text-xs text-gray-400 mt-1">{hint}</p>
      {error && <p id={`${id}-err`} className={errCls} role="alert">{error}</p>}
    </>
  );
}

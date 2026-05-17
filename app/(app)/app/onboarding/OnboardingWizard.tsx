"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { updateProfile } from "@/app/(app)/actions";
import { validateRequired, validateHouseholdSize, validateAmount, hasErrors } from "@/lib/validation";

interface Props {
  email: string;
  profile: { full_name: string | null; monthly_income_cents: number | null; household_size: number | null } | null;
  hasAccounts: boolean;
  hasBudgets: boolean;
}

const STEPS = ["Welcome", "Profile", "Accounts", "Budget", "Done"];

type FieldErrors = { full_name: string | null; household_size: string | null; monthly_income: string | null };

const inputCls = "w-full px-3 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-brand-green";
const inputErrCls = "w-full px-3 py-2.5 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-rose-400";
const labelCls = "block text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5";
const errCls = "text-xs text-rose-500 mt-1";

export default function OnboardingWizard({ email, profile, hasAccounts, hasBudgets }: Props) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({ full_name: null, household_size: null, monthly_income: null });

  const [fullName, setFullName] = useState(profile?.full_name ?? "");
  const [householdSize, setHouseholdSize] = useState(
    profile?.household_size ? String(profile.household_size) : ""
  );
  const [monthlyIncome, setMonthlyIncome] = useState(
    profile?.monthly_income_cents ? String(profile.monthly_income_cents / 100) : ""
  );

  function validateProfile(): FieldErrors {
    return {
      full_name: validateRequired(fullName, "Your name"),
      household_size: validateHouseholdSize(householdSize),
      monthly_income: monthlyIncome.trim() ? validateAmount(monthlyIncome, "Monthly income", { allowZero: true }) : null,
    };
  }

  async function saveProfile() {
    const errors = validateProfile();
    setFieldErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true);
    setServerError(null);
    const result = await updateProfile({ full_name: fullName, household_size: householdSize, monthly_income: monthlyIncome });
    setSaving(false);
    if (result?.error) { setServerError(result.error); return; }
    setStep(2);
  }

  const progressPct = Math.round((step / (STEPS.length - 1)) * 100);

  return (
    <div className="w-full max-w-lg">
      {/* Progress */}
      <div className="mb-8" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100} aria-label={`Onboarding step ${step + 1} of ${STEPS.length}`}>
        <div className="flex justify-between text-xs text-slate-400 dark:text-slate-500 mb-2">
          <span>Step {step + 1} of {STEPS.length}</span>
          <span>{STEPS[step]}</span>
        </div>
        <div className="h-1.5 bg-stone-200 dark:bg-gray-700 rounded-full overflow-hidden">
          <div
            className="h-full bg-brand-green rounded-full transition-all duration-500"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-8">
        {/* Step 0: Welcome */}
        {step === 0 && (
          <div className="text-center space-y-4">
            <div className="text-5xl mb-2" aria-hidden="true">👋</div>
            <h1 className="text-2xl font-bold text-brand-black dark:text-white">Welcome to Make It Compound!</h1>
            <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
              Let&apos;s get your financial dashboard set up. It only takes a few minutes.
            </p>
            <p className="text-xs text-slate-400 dark:text-slate-500">Signed in as {email}</p>
            <button
              onClick={() => setStep(1)}
              className="mt-4 w-full py-3 bg-brand-green text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors"
            >
              Let&apos;s go →
            </button>
          </div>
        )}

        {/* Step 1: Profile */}
        {step === 1 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-bold text-brand-black dark:text-white mb-1">Tell us about yourself</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">This helps personalize your financial picture.</p>
            </div>

            <div>
              <label htmlFor="ob-name" className={labelCls}>Your name <span className="text-rose-500">*</span></label>
              <input
                id="ob-name"
                type="text"
                value={fullName}
                onChange={e => { setFullName(e.target.value); setFieldErrors(f => ({ ...f, full_name: null })); }}
                placeholder="Jane Smith"
                maxLength={100}
                autoComplete="name"
                aria-required="true"
                aria-describedby={fieldErrors.full_name ? "ob-name-err" : undefined}
                aria-invalid={!!fieldErrors.full_name}
                className={fieldErrors.full_name ? inputErrCls : inputCls}
              />
              {fieldErrors.full_name && <p id="ob-name-err" className={errCls} role="alert">{fieldErrors.full_name}</p>}
            </div>

            <div>
              <label htmlFor="ob-household" className={labelCls}>Household size</label>
              <input
                id="ob-household"
                type="number"
                value={householdSize}
                onChange={e => { setHouseholdSize(e.target.value); setFieldErrors(f => ({ ...f, household_size: null })); }}
                placeholder="2"
                min="1"
                max="20"
                step="1"
                aria-describedby={fieldErrors.household_size ? "ob-household-err" : undefined}
                aria-invalid={!!fieldErrors.household_size}
                className={fieldErrors.household_size ? inputErrCls : inputCls}
              />
              {fieldErrors.household_size && <p id="ob-household-err" className={errCls} role="alert">{fieldErrors.household_size}</p>}
            </div>

            <div>
              <label htmlFor="ob-income" className={labelCls}>Monthly take-home income</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400" aria-hidden="true">$</span>
                <input
                  id="ob-income"
                  type="number"
                  value={monthlyIncome}
                  onChange={e => { setMonthlyIncome(e.target.value); setFieldErrors(f => ({ ...f, monthly_income: null })); }}
                  placeholder="5000"
                  min="0"
                  max="999999999"
                  step="0.01"
                  aria-describedby={fieldErrors.monthly_income ? "ob-income-err" : "ob-income-hint"}
                  aria-invalid={!!fieldErrors.monthly_income}
                  className={`${fieldErrors.monthly_income ? inputErrCls : inputCls} pl-7`}
                />
              </div>
              <p id="ob-income-hint" className="text-xs text-slate-400 mt-1">After taxes, optional</p>
              {fieldErrors.monthly_income && <p id="ob-income-err" className={errCls} role="alert">{fieldErrors.monthly_income}</p>}
            </div>

            {serverError && (
              <p className="text-xs text-rose-500 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2" role="alert">
                {serverError}
              </p>
            )}

            <div className="flex gap-3 pt-2">
              <button
                onClick={() => setStep(0)}
                className="flex-1 py-2.5 border border-stone-200 dark:border-gray-700 rounded-xl text-sm font-medium text-slate-500 dark:text-slate-400 hover:border-stone-300 dark:hover:border-gray-600 transition-colors"
              >
                Back
              </button>
              <button
                onClick={saveProfile}
                disabled={saving}
                aria-disabled={saving}
                className="flex-1 py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
              >
                {saving ? "Saving…" : "Continue →"}
              </button>
            </div>
          </div>
        )}

        {/* Step 2: Accounts */}
        {step === 2 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-bold text-brand-black dark:text-white mb-1">Add your accounts</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">Track your checking, savings, and credit cards in one place.</p>
            </div>

            {hasAccounts ? (
              <div className="flex items-center gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-900/40">
                <span className="text-xl" aria-hidden="true">✓</span>
                <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">Accounts already added!</p>
              </div>
            ) : (
              <div className="p-4 bg-stone-50 dark:bg-gray-800 rounded-xl border border-stone-200 dark:border-gray-700 text-sm text-slate-500 dark:text-slate-400">
                You can add your accounts manually from the Accounts page. Bank linking via Plaid is coming soon.
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Link
                href="/app/accounts"
                className="w-full py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold text-center hover:bg-brand-green/90 transition-colors"
              >
                {hasAccounts ? "Manage accounts" : "Add accounts →"}
              </Link>
              <button
                onClick={() => setStep(3)}
                className="w-full py-2.5 border border-stone-200 dark:border-gray-700 rounded-xl text-sm font-medium text-slate-500 dark:text-slate-400 hover:border-stone-300 dark:hover:border-gray-600 transition-colors"
              >
                Skip for now
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Budget */}
        {step === 3 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-bold text-brand-black dark:text-white mb-1">Set your budget</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">Assign monthly spending limits to your categories.</p>
            </div>

            {hasBudgets ? (
              <div className="flex items-center gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-900/40">
                <span className="text-xl" aria-hidden="true">✓</span>
                <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">Budget already set up!</p>
              </div>
            ) : (
              <div className="p-4 bg-stone-50 dark:bg-gray-800 rounded-xl border border-stone-200 dark:border-gray-700 text-sm text-slate-500 dark:text-slate-400">
                Head to the Budget page to set monthly limits for each spending category.
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Link
                href="/app/budget"
                className="w-full py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold text-center hover:bg-brand-green/90 transition-colors"
              >
                {hasBudgets ? "View budget" : "Set up budget →"}
              </Link>
              <button
                onClick={() => setStep(4)}
                className="w-full py-2.5 border border-stone-200 dark:border-gray-700 rounded-xl text-sm font-medium text-slate-500 dark:text-slate-400 hover:border-stone-300 dark:hover:border-gray-600 transition-colors"
              >
                Skip for now
              </button>
            </div>
          </div>
        )}

        {/* Step 4: Done */}
        {step === 4 && (
          <div className="text-center space-y-4">
            <div className="text-5xl mb-2" aria-hidden="true">🎉</div>
            <h2 className="text-2xl font-bold text-brand-black dark:text-white">You&apos;re all set!</h2>
            <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
              Your financial dashboard is ready. Start by reviewing your accounts and setting a monthly budget.
            </p>
            <div className="flex flex-col gap-2 pt-2">
              <Link
                href="/app"
                className="w-full py-3 bg-brand-green text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors"
              >
                Go to Dashboard →
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

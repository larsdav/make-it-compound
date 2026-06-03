"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { updateProfile } from "@/app/(app)/actions";
import { setOnboardingStep, completeOnboarding, saveOnboardingAnswers, acceptOnboardingTerms } from "./actions";
import type { BiggestStress, EmergencyFund } from "@/schemas/domain/lifecycle";
import { validateRequired, validateHouseholdSize, validateAmount, hasErrors } from "@/lib/form-validation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";

interface Props {
  email: string;
  profile: { full_name: string | null; monthly_income_cents: number | null; household_size: number | null } | null;
  hasAccounts: boolean;
  hasBudgets: boolean;
  /** Step to resume on (clamped server-side to a valid index). */
  initialStep: number;
}

const STEPS = ["Welcome", "Profile", "Accounts", "Budget", "Done"] as const;

type FieldErrors = { full_name: string | null; household_size: string | null; monthly_income: string | null };

const inputCls    = "w-full px-3 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-brand-green";
const inputErrCls = "w-full px-3 py-2.5 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-rose-400";
const labelCls    = "block text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5";
const errCls      = "text-xs text-rose-500 mt-1";

export default function OnboardingWizard({ email, profile, hasAccounts, hasBudgets, initialStep }: Props) {
  const router = useRouter();
  const [step, setStep] = useState(initialStep);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({ full_name: null, household_size: null, monthly_income: null });
  const [tosAccepted, setTosAccepted] = useState(false);
  const [tosError, setTosError] = useState(false);
  const [, startTransition] = useTransition();

  const [fullName, setFullName] = useState(profile?.full_name ?? "");
  const [householdSize, setHouseholdSize] = useState(
    profile?.household_size ? String(profile.household_size) : ""
  );
  const [monthlyIncome, setMonthlyIncome] = useState(
    profile?.monthly_income_cents ? String(profile.monthly_income_cents / 100) : ""
  );
  const [biggestStress, setBiggestStress] = useState<BiggestStress | "">("");
  const [emergencyFund, setEmergencyFund] = useState<EmergencyFund | "">("");

  /**
   * Move to a new step AND persist it server-side. The local optimistic
   * update is what the user sees immediately; the server call records the
   * transition for resume + analytics. We don't surface server errors here
   * because the persistence is non-blocking — if it fails the user just
   * resumes on the previous step next time.
   */
  function goToStep(next: number) {
    setStep(next);
    startTransition(() => { void setOnboardingStep({ step: next }); });
  }

  function validateProfile(): FieldErrors {
    return {
      full_name:      validateRequired(fullName, "Your name"),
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

    // Persist survey answers if the user filled them in. Fire-and-forget —
    // a survey failure doesn't block progression through the wizard.
    if (biggestStress && emergencyFund) {
      const incomeVal = parseFloat(monthlyIncome);
      void saveOnboardingAnswers({
        monthlyTakeHome:     isFinite(incomeVal) ? Math.round(incomeVal * 100) : 0,
        biggestStress,
        emergencyFundStatus: emergencyFund,
      });
    }

    goToStep(2);
  }

  async function finishOnboarding() {
    setSaving(true);
    const result = await completeOnboarding();
    setSaving(false);
    if (result?.error) {
      setServerError(result.error);
      return;
    }
    // completeOnboarding() calls redirect("/app") server-side when onboarding
    // is newly completed — the browser follows that redirect automatically.
    // We only reach here on the early-return path (already completed).
    // Do NOT call router.refresh() here — it would re-render the onboarding
    // page (resetting to step 0) while the navigation to /app is in flight.
    router.push("/app");
  }

  const progressPct = Math.round((step / (STEPS.length - 1)) * 100);

  return (
    <div className="w-full max-w-lg">
      {/* Progress */}
      <div className="mb-8" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100} aria-label={`Onboarding step ${step + 1} of ${STEPS.length}`}>
        <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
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

      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-5 sm:p-8">
        {/* Step 0: Welcome + ToS */}
        {step === 0 && (
          <div className="space-y-5">
            <div className="text-center">
              <div className="text-5xl mb-2" aria-hidden="true">👋</div>
              <h1 className="text-2xl font-bold text-brand-black dark:text-white">Welcome to Make It Compound!</h1>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed mt-2">
                Let&apos;s get your financial dashboard set up. It only takes a few minutes.
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Signed in as {email}</p>
            </div>

            <div className="bg-stone-50 dark:bg-gray-800 rounded-xl p-4 border border-stone-200 dark:border-gray-700 space-y-3">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Before we begin</p>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tosAccepted}
                  onChange={e => { setTosAccepted(e.target.checked); setTosError(false); }}
                  className="mt-0.5 w-4 h-4 rounded border-stone-300 text-brand-green focus:ring-brand-green shrink-0"
                  aria-describedby={tosError ? "ob-tos-error" : undefined}
                  aria-invalid={tosError}
                />
                <span className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  I agree to the{" "}
                  <Link href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
                    Terms &amp; Conditions
                  </Link>{" "}
                  and{" "}
                  <Link href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
                    Privacy Policy
                  </Link>
                  , including storage of financial data and use of Plaid for optional bank connections.
                </span>
              </label>
              {tosError && (
                <p id="ob-tos-error" className="text-xs text-rose-600 pl-7" role="alert">
                  Please accept the Terms &amp; Conditions to continue.
                </p>
              )}
            </div>

            {serverError && step === 0 && (
              <p className="text-xs text-rose-600" role="alert">{serverError}</p>
            )}

            <button
              disabled={saving}
              onClick={async () => {
                if (!tosAccepted) { setTosError(true); return; }
                // Record acceptance server-side BEFORE advancing — this is the
                // durable, audit-logged consent record. Only advance if the
                // server accepted it, so we never let a user past step 0
                // without a recorded acceptance.
                setSaving(true);
                setServerError(null);
                const res = await acceptOnboardingTerms({ accepted: true });
                setSaving(false);
                if (res?.error) { setServerError(res.error); return; }
                goToStep(1);
              }}
              className="w-full py-3 bg-brand-green text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors disabled:opacity-60"
            >
              Let&apos;s go →
            </button>
          </div>
        )}

        {/* Step 1: Profile */}
        {step === 1 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-bold text-brand-black dark:text-white mb-1">Tell Us About Yourself</h2>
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

            <div>
              <label htmlFor="ob-stress" className={labelCls}>What&apos;s your biggest money stress?</label>
              <select
                id="ob-stress"
                value={biggestStress}
                onChange={e => setBiggestStress(e.target.value as BiggestStress)}
                className={inputCls}
              >
                <option value="">— choose one —</option>
                <option value="not_enough_month">Running out of money before month-end</option>
                <option value="credit_card_debt">Credit card or loan debt</option>
                <option value="no_emergency_fund">No emergency fund</option>
                <option value="partner_conflict">Money disagreements with my partner</option>
                <option value="just_curious">Just here to explore</option>
              </select>
            </div>

            <div>
              <p className={labelCls} id="ob-efund-label">Emergency fund status</p>
              <div role="radiogroup" aria-labelledby="ob-efund-label" className="space-y-2">
                {([
                  ["none",          "No emergency fund yet"],
                  ["some",          "Less than 1 month of expenses"],
                  ["one_to_three",  "1–3 months covered"],
                  ["three_plus",    "3+ months (fully funded)"],
                ] as [EmergencyFund, string][]).map(([val, label]) => (
                  <label key={val} className="flex items-center gap-2.5 cursor-pointer group">
                    <input
                      type="radio"
                      name="ob-efund"
                      value={val}
                      checked={emergencyFund === val}
                      onChange={() => setEmergencyFund(val)}
                      className="w-4 h-4 text-brand-green border-stone-300 focus:ring-brand-green"
                    />
                    <span className="text-sm text-slate-700 dark:text-slate-300 group-hover:text-brand-black dark:group-hover:text-white transition-colors">
                      {label}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {serverError && (
              <p className="text-xs text-rose-500 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2" role="alert">
                {serverError}
              </p>
            )}

            <div className="flex gap-3 pt-2">
              <button
                onClick={() => goToStep(0)}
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
              <h2 className="text-xl font-bold text-brand-black dark:text-white mb-1">Add Your Accounts</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">Track your checking, savings, and credit cards in one place.</p>
            </div>

            {hasAccounts ? (
              <div className="flex items-center gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-900/40">
                <span className="text-xl" aria-hidden="true">✓</span>
                <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">Accounts already added!</p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="p-4 bg-stone-50 dark:bg-gray-800 rounded-xl border border-stone-200 dark:border-gray-700 text-sm text-slate-500 dark:text-slate-400">
                  Add your checking, savings, credit cards, and loans to see your full financial picture. You can enter them manually now, or your coach may connect them via Plaid.
                </div>

                {/* Plaid explanation — what it is, what it does, what it never sees */}
                <details className="bg-blue-50 dark:bg-blue-950/20 rounded-xl border border-blue-200 dark:border-blue-800/40 overflow-hidden group">
                  <summary className="p-4 cursor-pointer list-none flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-blue-700 dark:text-blue-400 mb-1">About Plaid bank connections</p>
                      <p className="text-xs text-blue-700 dark:text-blue-400 leading-relaxed">
                        If your coach connects your bank, we use Plaid — a service that powers Venmo, Robinhood, and 8,000+ apps.
                      </p>
                    </div>
                    <span className="text-blue-700 dark:text-blue-400 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true">▾</span>
                  </summary>

                  <div className="px-4 pb-4 space-y-3 text-xs text-blue-700 dark:text-blue-400 leading-relaxed">
                    <div>
                      <p className="font-semibold mb-1">What is Plaid?</p>
                      <p>
                        Plaid is a regulated financial-data network that lets you securely share read-only access to your bank
                        accounts with apps you choose. It&apos;s used by major banks, brokers, and budgeting apps.
                      </p>
                    </div>

                    <div>
                      <p className="font-semibold mb-1">Why we need bank access</p>
                      <p>
                        With Plaid, your transactions and balances sync automatically — no manual entry, no spreadsheets.
                        Your coach can see the same picture you do, so coaching sessions focus on decisions rather than data entry.
                      </p>
                    </div>

                    <div>
                      <p className="font-semibold mb-1">What we receive</p>
                      <ul className="list-disc list-inside space-y-0.5 ml-1">
                        <li>Account names, types, and balances</li>
                        <li>Transaction history (date, amount, merchant)</li>
                        <li>The institution name</li>
                      </ul>
                    </div>

                    <div>
                      <p className="font-semibold mb-1">What we never see</p>
                      <ul className="list-disc list-inside space-y-0.5 ml-1">
                        <li>Your bank username or password — those go directly to Plaid</li>
                        <li>The ability to move money — Plaid grants read-only access</li>
                        <li>Your full account number</li>
                      </ul>
                    </div>

                    <div>
                      <p className="font-semibold mb-1">Control</p>
                      <p>
                        You can disconnect any bank from your Accounts page at any time — instantly revoking access at Plaid
                        and deleting the synced data. Deleting your account does the same automatically.
                      </p>
                    </div>

                    <div className="pt-1">
                      <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-500 underline hover:text-blue-800 dark:hover:text-blue-300">
                        Read our full Privacy Policy →
                      </a>
                    </div>
                  </div>
                </details>
              </div>
            )}

            <div className="flex flex-col gap-2">
              {hasAccounts ? (
                <Link
                  href="/app/accounts"
                  className="w-full py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold text-center hover:bg-brand-green/90 transition-colors"
                >
                  Manage accounts
                </Link>
              ) : (
                <PlaidLinkButton
                  label="Connect a bank →"
                  className="w-full py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold text-center hover:bg-brand-green/90 transition-colors disabled:opacity-50"
                  onLinked={() => goToStep(3)}
                />
              )}
              {!hasAccounts && (
                <Link
                  href="/app/accounts"
                  className="w-full py-2.5 border border-stone-200 dark:border-gray-700 rounded-xl text-sm font-medium text-slate-500 dark:text-slate-400 text-center hover:border-stone-300 dark:hover:border-gray-600 transition-colors"
                >
                  Add manually instead
                </Link>
              )}
              <button
                onClick={() => goToStep(3)}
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
              <h2 className="text-xl font-bold text-brand-black dark:text-white mb-1">Set Your Budget</h2>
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
                onClick={() => goToStep(4)}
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

            {serverError && (
              <p className="text-xs text-rose-500 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2" role="alert">
                {serverError}
              </p>
            )}

            <div className="flex flex-col gap-2 pt-2">
              <button
                onClick={finishOnboarding}
                disabled={saving}
                aria-disabled={saving}
                className="w-full py-3 bg-brand-green text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors disabled:opacity-50"
              >
                {saving ? "Finishing up…" : "Go to Dashboard →"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

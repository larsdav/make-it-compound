"use client";

import { useState, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateProfile } from "@/app/(app)/actions";
import { setOnboardingStep, completeOnboarding, saveOnboardingAnswers, acceptOnboardingTerms, skipOnboardingPlaid } from "./actions";
import type { BiggestStress, EmergencyFund } from "@/schemas/domain/lifecycle";
import { validateRequired, validateHouseholdSize, validateAmount, hasErrors } from "@/lib/form-validation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import OnboardingProgress from "@/components/onboarding/OnboardingProgress";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Heading from "@/components/ui/Heading";
import Alert from "@/components/ui/Alert";
import Checkbox from "@/components/ui/Checkbox";
import Select from "@/components/ui/Select";
import TextLink from "@/components/ui/TextLink";
import { toastActionError } from "@/lib/errors/stale-deployment";

interface Props {
  email: string;
  profile: { full_name: string | null; monthly_income_cents: number | null; household_size: number | null } | null;
  hasAccounts: boolean;
  /** Step to resume on (clamped server-side to a valid index). */
  initialStep: number;
}

// Wizard-local steps 0–2. The shared OnboardingProgress strip shows two more
// phases after these (budget method, budget setup) — leaving the Accounts
// step hands off into those flows via completeOnboarding()'s method-aware
// redirect, so onboarding reads as ONE continuous flow.

type FieldErrors = { full_name: string | null; household_size: string | null; monthly_income: string | null };

/** sessionStorage key for wizard draft persistence. */
const DRAFT_KEY = "mic-onboarding-draft";

interface WizardDraft {
  step: number;
  fullName: string;
  householdSize: string;
  monthlyIncome: string;
}

const inputCls    = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const inputErrCls = "w-full px-3 py-2.5 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-rose-400";
const labelCls    = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const errCls      = "text-xs text-rose-500 mt-1";

export default function OnboardingWizard({ email, profile, hasAccounts, initialStep }: Props) {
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

  // Guard so draft hydration only fires once on mount (not on every render).
  const draftHydrated = useRef(false);

  // Rehydrate draft from sessionStorage on mount — only if it holds a step
  // that is strictly ahead of the server-supplied initialStep, so we never
  // regress a user who already advanced server-side and refreshed.
  useEffect(() => {
    if (draftHydrated.current) return;
    draftHydrated.current = true;
    try {
      const raw = typeof window !== "undefined" ? sessionStorage.getItem(DRAFT_KEY) : null;
      if (!raw) return;
      const draft = JSON.parse(raw) as WizardDraft;
      // Only rehydrate step-1 field values (step 0 is ToS — no draft needed;
      // step 2+ has no editable fields to restore).
      if (draft.step === 1 && draft.step >= initialStep) {
        // These setstates intentionally run post-hydration inside the effect
        // (not as lazy useState initializers): reading sessionStorage during
        // render would diverge from the server-rendered HTML and cause a React
        // hydration mismatch. This is the canonical "rehydrate from browser
        // storage after mount" exception to set-state-in-effect.
        /* eslint-disable react-hooks/set-state-in-effect */
        if (draft.fullName) setFullName(draft.fullName);
        if (draft.householdSize) setHouseholdSize(draft.householdSize);
        if (draft.monthlyIncome) setMonthlyIncome(draft.monthlyIncome);
        // Restore step if ahead of server state (but cap at 1 — only step 1
        // has draft fields worth restoring; step 2 is always re-computed).
        if (draft.step > initialStep) setStep(draft.step);
        /* eslint-enable react-hooks/set-state-in-effect */
      }
    } catch {
      // Malformed draft — silently ignore.
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounce-save draft whenever step-1 fields change.
  const draftSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // Only persist draft while on step 1 (the only step with editable fields).
    if (step !== 1) return;
    if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current);
    draftSaveTimer.current = setTimeout(() => {
      try {
        if (typeof window !== "undefined") {
          const draft: WizardDraft = { step, fullName, householdSize, monthlyIncome };
          sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
        }
      } catch {
        // sessionStorage unavailable (e.g. private-browsing quota) — ignore.
      }
    }, 400);
    return () => {
      if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current);
    };
  }, [step, fullName, householdSize, monthlyIncome]);

  /**
   * Move to a new step AND persist it server-side. The local optimistic
   * update is what the user sees immediately; the server call records the
   * transition for resume + analytics. We don't surface server errors here
   * because the persistence is non-blocking — if it fails the user just
   * resumes on the previous step next time.
   */
  function goToStep(next: number) {
    setStep(next);
    startTransition(() => {
      // Deliberately non-blocking (a lost step just means resuming a step back),
      // but the rejection is handled rather than left floating so it reaches
      // Sentry instead of the window's unhandled-rejection path.
      void setOnboardingStep({ step: next }).catch((err) => {
        logClientError("onboarding.step_persist_failed", err, { module: "app.onboarding", step: next });
      });
    });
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
    let result: Awaited<ReturnType<typeof updateProfile>>;
    try {
      result = await updateProfile({ full_name: fullName, household_size: householdSize, monthly_income: monthlyIncome });
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC) — reset out of
      // the saving state so the wizard isn't stuck on a disabled button.
      logClientError("onboarding.save_profile_failed", e, { module: "onboarding.wizard" });
      setServerError(GENERIC_ERRORS.unreachable);
      setSaving(false);
      return;
    }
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
      }).catch((err) => {
        // Survey answers are optional analytics — a failure must never block
        // the wizard, but it shouldn't vanish silently either.
        logClientError("onboarding.survey_save_failed", err, { module: "app.onboarding" });
      });
    }

    // Clear the draft — the user has moved past the profile step.
    try { if (typeof window !== "undefined") sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
    goToStep(2);
  }

  async function finishOnboarding() {
    setSaving(true);
    setServerError(null);
    let result: Awaited<ReturnType<typeof completeOnboarding>>;
    try {
      result = await completeOnboarding();
    } catch (e) {
      // Success is a framework-handled server redirect (not a catchable throw),
      // so landing here is a genuine failure — reset out of the saving state.
      logClientError("onboarding.complete_failed", e, { module: "onboarding.wizard" });
      setServerError(GENERIC_ERRORS.unreachable);
      setSaving(false);
      return;
    }
    setSaving(false);
    if (result?.error) {
      setServerError(result.error);
      return;
    }
    // completeOnboarding() redirects server-side into the next onboarding
    // phase (the method picker, or the resolved method's setup flow) when
    // onboarding is newly completed — the browser follows that automatically.
    // We only reach here on the early-return path (already completed): go to
    // the universal budget-setup entry point, which itself forwards to the
    // right flow (or /app when setup is already done). Do NOT call
    // router.refresh() here — it would re-render the onboarding page
    // (resetting to step 0) while the navigation is in flight.
    router.push("/app/onboarding/method");
  }

  return (
    <div className="w-full max-w-lg">
      <OnboardingProgress phase={step} />

      <Card bordered className="p-5 sm:p-8">
        {/* Step 0: Welcome + ToS */}
        {step === 0 && (
          <div className="space-y-5">
            <div className="text-center">
              <div className="text-5xl mb-2" aria-hidden="true">👋</div>
              <Heading level={2}>Welcome to Make It Compound!</Heading>
              <p className="text-gray-500 dark:text-ink-50/65 leading-relaxed mt-2">
                Let&apos;s get your financial dashboard set up. It only takes a few minutes.
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">Signed in as {email}</p>
            </div>

            <div className="bg-stone-50 dark:bg-ink-750 rounded-xl p-4 border border-stone-200 dark:border-white/5 space-y-3">
              <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Before We Begin</p>
              <Checkbox
                checked={tosAccepted}
                onChange={e => { setTosAccepted(e.target.checked); setTosError(false); }}
                aria-describedby={tosError ? "ob-tos-error" : undefined}
                aria-invalid={tosError}
                label={
                  <span className="text-gray-600 dark:text-ink-50/80 leading-relaxed">
                    I agree to the{" "}
                    <TextLink href="/terms" external>
                      Terms &amp; Conditions
                    </TextLink>{" "}
                    and{" "}
                    <TextLink href="/privacy" external>
                      Privacy Policy
                    </TextLink>
                    , including storage of financial data and use of Plaid for optional bank connections.
                  </span>
                }
              />
              {tosError && (
                <p id="ob-tos-error" className="text-xs text-rose-600 pl-7" role="alert">
                  Please accept the Terms &amp; Conditions to continue.
                </p>
              )}
            </div>

            {serverError && step === 0 && (
              <p className="text-xs text-rose-600" role="alert">{serverError}</p>
            )}

            <Button
              type="button"
              variant="primary"
              fullWidth
              disabled={saving}
              onClick={async () => {
                if (!tosAccepted) { setTosError(true); return; }
                // Record acceptance server-side BEFORE advancing — this is the
                // durable, audit-logged consent record. Only advance if the
                // server accepted it, so we never let a user past step 0
                // without a recorded acceptance.
                setSaving(true);
                setServerError(null);
                let res: Awaited<ReturnType<typeof acceptOnboardingTerms>>;
                try {
                  res = await acceptOnboardingTerms({ accepted: true, ua: navigator.userAgent });
                } catch (e) {
                  logClientError("onboarding.accept_terms_failed", e, { module: "onboarding.wizard" });
                  setServerError(GENERIC_ERRORS.unreachable);
                  setSaving(false);
                  return;
                }
                setSaving(false);
                if (res?.error) { setServerError(res.error); return; }
                goToStep(1);
              }}
            >
              Let&apos;s go →
            </Button>
          </div>
        )}

        {/* Step 1: Profile */}
        {step === 1 && (
          <form
            className="space-y-5"
            onSubmit={e => { e.preventDefault(); saveProfile(); }}
          >
            <div>
              <Heading level={3} as="h2" className="mb-1">Tell Us About Yourself</Heading>
              <p className="text-sm text-gray-500 dark:text-ink-50/65">
                This helps personalize your financial picture. Only your name is required —
                everything else on this step is optional.
              </p>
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
                autoFocus
                enterKeyHint="next"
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
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400" aria-hidden="true">$</span>
                <input
                  id="ob-income"
                  type="text"
                  inputMode="decimal"
                  value={monthlyIncome}
                  onChange={e => { setMonthlyIncome(e.target.value); setFieldErrors(f => ({ ...f, monthly_income: null })); }}
                  placeholder="5000"
                  autoComplete="off"
                  enterKeyHint="done"
                  aria-describedby={fieldErrors.monthly_income ? "ob-income-err" : "ob-income-hint"}
                  aria-invalid={!!fieldErrors.monthly_income}
                  className={`${fieldErrors.monthly_income ? inputErrCls : inputCls} pl-7`}
                />
              </div>
              <p id="ob-income-hint" className="text-xs text-gray-400 mt-1">After taxes, optional</p>
              {fieldErrors.monthly_income && <p id="ob-income-err" className={errCls} role="alert">{fieldErrors.monthly_income}</p>}
            </div>

            <Select
              id="ob-stress"
              label="What's your biggest money stress?"
              value={biggestStress}
              onChange={e => setBiggestStress(e.target.value as BiggestStress)}
            >
              <option value="">— choose one —</option>
              <option value="not_enough_month">Running out of money before month-end</option>
              <option value="credit_card_debt">Credit card or loan debt</option>
              <option value="no_emergency_fund">No emergency fund</option>
              <option value="partner_conflict">Money disagreements with my partner</option>
              <option value="just_curious">Just here to explore</option>
            </Select>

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
                    <span className="text-sm text-gray-700 dark:text-ink-50/80 group-hover:text-brand-black dark:group-hover:text-ink-50 transition-colors">
                      {label}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {serverError && <Alert variant="danger">{serverError}</Alert>}

            <div className="flex gap-3 pt-2">
              <Button
                type="button"
                variant="neutral"
                size="sm"
                onClick={() => goToStep(0)}
                className="flex-1"
              >
                Back
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={saving}
                aria-disabled={saving}
                className="flex-1"
              >
                {saving ? "Saving…" : "Continue →"}
              </Button>
            </div>
          </form>
        )}

        {/* Step 2: Accounts */}
        {step === 2 && (
          <div className="space-y-5">
            <div>
              <Heading level={3} as="h2" className="mb-1">Add Your Accounts</Heading>
              <p className="text-sm text-gray-500 dark:text-ink-50/65">Track your checking, savings, and credit cards in one place.</p>
            </div>

            {hasAccounts ? (
              <Alert variant="success">Accounts already added!</Alert>
            ) : (
              <div className="space-y-3">
                <div className="p-4 bg-stone-50 dark:bg-ink-750 rounded-xl border border-stone-200 dark:border-white/5 text-sm text-gray-500 dark:text-ink-50/65">
                  Add your checking, savings, credit cards, and loans to see your full financial picture. You can enter them manually now, or your coach may connect them via Plaid.
                </div>

                {/* Plaid explanation — what it is, what it does, what it never sees.
                    Restyled to the flow's neutral card idiom (stone/ink surface,
                    rounded-xl, border, p-4 — matching the sibling card above and
                    the step-0 "Before We Begin" card) instead of a one-off blue
                    callout (2026-07-10 UI audit). Still collapsible. */}
                <details className="bg-stone-50 dark:bg-ink-750 rounded-xl border border-stone-200 dark:border-white/5 overflow-hidden group">
                  <summary className="p-4 cursor-pointer list-none flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-gray-700 dark:text-ink-50 mb-1">About Plaid bank connections</p>
                      <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
                        If your coach connects your bank, we use Plaid — a service that powers Venmo, Robinhood, and 8,000+ apps.
                      </p>
                    </div>
                    <span className="text-gray-400 dark:text-ink-50/50 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true">▾</span>
                  </summary>

                  <div className="px-4 pb-4 space-y-3 text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed border-t border-stone-200 dark:border-white/5 pt-3">
                    <div>
                      <p className="font-semibold text-gray-700 dark:text-ink-50 mb-1">What is Plaid?</p>
                      <p>
                        Plaid is a regulated financial-data network that lets you securely share read-only access to your bank
                        accounts with apps you choose. It&apos;s used by major banks, brokers, and budgeting apps.
                      </p>
                    </div>

                    <div>
                      <p className="font-semibold text-gray-700 dark:text-ink-50 mb-1">Why we need bank access</p>
                      <p>
                        With Plaid, your transactions and balances sync automatically — no manual entry, no spreadsheets.
                        Your coach can see the same picture you do, so coaching sessions focus on decisions rather than data entry.
                      </p>
                    </div>

                    <div>
                      <p className="font-semibold text-gray-700 dark:text-ink-50 mb-1">What we receive</p>
                      <ul className="list-disc list-inside space-y-0.5 ml-1">
                        <li>Account names, types, and balances</li>
                        <li>Transaction history (date, amount, merchant)</li>
                        <li>The institution name</li>
                      </ul>
                    </div>

                    <div>
                      <p className="font-semibold text-gray-700 dark:text-ink-50 mb-1">What we never see</p>
                      <ul className="list-disc list-inside space-y-0.5 ml-1">
                        <li>Your bank username or password — those go directly to Plaid</li>
                        <li>The ability to move money — Plaid grants read-only access</li>
                        <li>Your full account number</li>
                      </ul>
                    </div>

                    <div>
                      <p className="font-semibold text-gray-700 dark:text-ink-50 mb-1">Control</p>
                      <p>
                        You can disconnect any bank from your Accounts page at any time — instantly revoking access at Plaid
                        and deleting the synced data. Deleting your account does the same automatically.
                      </p>
                    </div>

                    <div className="pt-1">
                      <TextLink href="/privacy" external underline>
                        Read our full Privacy Policy →
                      </TextLink>
                    </div>
                  </div>
                </details>
              </div>
            )}

            {/* Handoff hint — the wizard flows straight into budget setup. */}
            <p className="text-xs text-gray-500 dark:text-ink-50/65">
              Next up: choose how you want to budget.
            </p>

            {serverError && <Alert variant="danger">{serverError}</Alert>}

            <div className="flex flex-col gap-2">
              {hasAccounts ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  fullWidth
                  onClick={() => void finishOnboarding()}
                  disabled={saving}
                  aria-disabled={saving}
                >
                  {saving ? "Saving…" : "Continue to budget setup →"}
                </Button>
              ) : (
                <>
                  <PlaidLinkButton
                    label="Connect a Bank →"
                    className="w-full py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold text-center hover:bg-brand-green/90 transition-colors disabled:opacity-50"
                    onLinked={() => void finishOnboarding()}
                  />
                  <Button
                    type="button"
                    variant="neutral"
                    size="sm"
                    fullWidth
                    onClick={() => {
                      // Not fire-and-forget: finishOnboarding() is chained off
                      // this, so a rejection used to strand the user on the last
                      // step with a dead button and no message.
                      void skipOnboardingPlaid()
                        .then(() => finishOnboarding())
                        .catch((err) => {
                          logClientError("onboarding.skip_plaid_failed", err, { module: "app.onboarding" });
                          toastActionError(err, "Couldn't skip that step. Check your connection and try again.");
                        });
                    }}
                    disabled={saving}
                    aria-disabled={saving}
                  >
                    {saving ? "Saving…" : "Skip for now"}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

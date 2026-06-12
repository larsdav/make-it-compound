"use client";

/**
 * Guided Pay Yourself First setup flow — 4 screens with internal step state
 * (no URL params): connect accounts → income → savings target → summary.
 * Talks to the /api/onboarding/pay-yourself-first/* routes (the same surface
 * mobile consumes).
 *
 * The key UI insight (specs/budget-methods.md): as the user adjusts their
 * target, the live "Available to spend" number is the whole method in one
 * number — make it prominent. The savings target is fixed-$ OR percentage
 * (segmented control); both derive savings_target_cents server-side on save.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { fmtCentsRound } from "@/lib/format";
import type { PayYourselfFirstSetupStateResponse, PayYourselfFirstTargetTypeWire } from "@/schemas/api/responses";

const STEPS = ["Accounts", "Income", "Savings", "Summary"] as const;

const cardCls   = "w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8";
const inputCls  = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls  = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls   = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

const SUGGESTED_PCTS = [10, 15, 20] as const;

function parseDollars(value: string): number | null {
  const n = parseFloat(value.replace(/[$,]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; code?: string }> {
  try {
    const res = await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as { code?: string } | null;
    return { ok: false, code: data?.code };
  } catch {
    return { ok: false };
  }
}

export default function PayYourselfFirstFlow({
  hasPlaid,
  coachConnected,
  initialIncomeCents,
  incomeSyncedFromProfile = false,
  firstSetup = false,
}: {
  hasPlaid: boolean;
  coachConnected: boolean;
  initialIncomeCents: number | null;
  /** Income comes from the (household-summed) profile take-home — the income
   *  input renders read-only with a "change it in Settings" note. */
  incomeSyncedFromProfile?: boolean;
  /** First-ever budget setup (new-user onboarding) — the summary screen is
   *  the whole flow's completion moment and gets the celebration framing. */
  firstSetup?: boolean;
}) {
  const router = useRouter();
  const [step, setStep] = useState(hasPlaid ? 1 : 0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // ── Screen 2 state ──
  const [incomeStr, setIncomeStr] = useState(
    initialIncomeCents !== null ? (initialIncomeCents / 100).toFixed(2) : "",
  );
  const [incomeCents, setIncomeCents] = useState<number | null>(initialIncomeCents);

  // ── Screen 3 state ──
  const [targetType, setTargetType] = useState<PayYourselfFirstTargetTypeWire>("percentage");
  const [pct, setPct] = useState(15);
  const [fixedStr, setFixedStr] = useState("");
  const resumeRequested = useRef(false);

  // Resume: restore a previously saved target over the defaults.
  useEffect(() => {
    if (resumeRequested.current) return;
    resumeRequested.current = true;
    fetch("/api/onboarding/pay-yourself-first/savings-target")
      .then((r) => (r.ok ? (r.json() as Promise<PayYourselfFirstSetupStateResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (data.monthlyIncomeCents !== null) {
          setIncomeCents(data.monthlyIncomeCents);
          setIncomeStr((data.monthlyIncomeCents / 100).toFixed(2));
        }
        if (data.savingsTarget) {
          setTargetType(data.savingsTarget.type);
          if (data.savingsTarget.type === "percentage") setPct(data.savingsTarget.value);
          else setFixedStr((data.savingsTarget.value / 100).toFixed(2));
        }
      })
      .catch((e: unknown) => {
        logClientError("pay_yourself_first.resume_failed", e, { module: "onboarding.pay-yourself-first" });
      });
  }, []);

  // The whole method in one pair of numbers — recomputed live as the target
  // moves. $1 floor on a percentage target mirrors the server.
  const targetCents = useMemo((): number | null => {
    if (targetType === "fixed_amount") return parseDollars(fixedStr);
    if (incomeCents === null) return null;
    return Math.max(100, Math.round((incomeCents * pct) / 100));
  }, [targetType, fixedStr, incomeCents, pct]);
  const availableCents = incomeCents !== null && targetCents !== null ? incomeCents - targetCents : null;
  const targetPctOfIncome = incomeCents !== null && incomeCents > 0 && targetCents !== null
    ? Math.round((targetCents / incomeCents) * 100)
    : null;

  const targetValid =
    targetCents !== null && targetCents > 0 &&
    (targetType === "percentage" || incomeCents === null || targetCents < incomeCents);

  // ── Screen 2 actions ──
  async function saveIncome() {
    const cents = parseDollars(incomeStr);
    if (cents === null || cents <= 0) {
      setError("Enter your monthly take-home pay to continue.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/pay-yourself-first/income", { monthlyIncomeCents: cents });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setIncomeCents(cents);
    setStep(2);
  }

  // ── Screen 3 actions ──
  async function saveTarget() {
    if (!targetValid || targetCents === null) {
      setError(
        targetType === "fixed_amount" && incomeCents !== null && targetCents !== null && targetCents >= incomeCents
          ? "Your savings target can't exceed your income."
          : "Enter a savings target to continue.",
      );
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/pay-yourself-first/savings-target", {
      savings_target_type:  targetType,
      savings_target_value: targetType === "percentage" ? pct : targetCents,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.code === "target_exceeds_income"
        ? "Your savings target can't exceed your income."
        : res.code === "income_missing"
          ? "Add your monthly income first."
          : GENERIC_ERRORS.unreachable);
      if (res.code === "income_missing") setStep(1);
      return;
    }
    setStep(3);
  }

  // ── Screen 4 actions ──
  async function finish() {
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/pay-yourself-first/complete", {});
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    router.push("/app");
  }

  return (
    <div className={cardCls}>
      {/* Step indicator */}
      <ol className="flex items-center gap-1.5 mb-8" aria-label="Setup progress">
        {STEPS.map((label, i) => (
          <li key={label} className="flex-1">
            <div
              className={`h-1.5 rounded-full ${i <= step ? "bg-brand-green dark:bg-emerald-400" : "bg-stone-200 dark:bg-ink-700"}`}
              aria-hidden
            />
            <span className={`mt-1.5 hidden sm:block text-[11px] font-semibold ${i === step ? "text-brand-green dark:text-emerald-400" : "text-gray-400 dark:text-ink-50/45"}`}>
              {label}
            </span>
          </li>
        ))}
      </ol>

      {error && (
        <p className="mb-4 text-sm text-rose-600 dark:text-rose-400" role="alert">{error}</p>
      )}

      {/* ── Screen 1: connect accounts ── */}
      {step === 0 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Connect your accounts</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Link your bank so we can show your spending automatically — and spot your savings
            transfer when it happens. Your credentials never touch our servers.
          </p>
          <div className="flex items-center gap-3">
            <PlaidLinkButton
              mode="create"
              label="Connect with Plaid"
              className={primaryBtnCls}
              onLinked={() => setStep(1)}
            />
            <button type="button" className={secondaryBtnCls} onClick={() => setStep(1)}>
              Skip for now
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 2: income ── */}
      {step === 1 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">How much do you bring home each month?</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            After taxes. If your income varies, use your typical lower month.
          </p>
          <label htmlFor="pyf-income" className={labelCls}>Monthly take-home (after taxes)</label>
          <input
            id="pyf-income"
            inputMode="decimal"
            placeholder="$0.00"
            value={incomeStr}
            onChange={(e) => setIncomeStr(e.target.value)}
            readOnly={incomeSyncedFromProfile}
            className={`${inputCls} text-lg font-semibold ${incomeSyncedFromProfile ? "mb-3 opacity-80" : "mb-8"}`}
          />
          {incomeSyncedFromProfile && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-8">
              Synced from the take-home income on your profile — for households, everyone&apos;s
              combined. To change it, update your profile in Settings.
            </p>
          )}
          <div className="flex justify-end">
            <button type="button" onClick={() => void saveIncome()} disabled={saving} className={primaryBtnCls}>
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 3: savings target (the core screen) ── */}
      {step === 2 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Set your savings target</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Move your savings first — then spend the rest however you like.
          </p>

          {/* Segmented control: fixed $ vs percentage */}
          <div role="radiogroup" aria-label="Savings target type" className="inline-flex rounded-xl border border-stone-200 dark:border-white/8 p-1 mb-6">
            {([
              ["percentage", "% of income"],
              ["fixed_amount", "Fixed amount"],
            ] as const).map(([type, label]) => (
              <button
                key={type}
                type="button"
                role="radio"
                aria-checked={targetType === type}
                onClick={() => setTargetType(type)}
                className={`px-4 py-2 rounded-lg text-xs font-semibold min-h-[36px] transition-colors ${
                  targetType === type
                    ? "bg-brand-green dark:bg-pine-deep text-white"
                    : "text-gray-600 dark:text-ink-50/80 hover:text-brand-black dark:hover:text-ink-50"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {targetType === "percentage" ? (
            <div className="mb-6">
              <div className="flex items-baseline justify-between mb-1">
                <label htmlFor="pyf-pct" className="text-sm font-bold text-brand-black dark:text-ink-50">
                  I want to save <span className="text-brand-green dark:text-emerald-400">{pct}%</span> of my income
                </label>
                {incomeCents !== null && targetCents !== null && (
                  <span className="text-sm font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(targetCents)}/mo</span>
                )}
              </div>
              <input
                id="pyf-pct"
                type="range"
                min={5}
                max={50}
                step={1}
                value={pct}
                onChange={(e) => setPct(Number(e.target.value))}
                className="w-full h-2 rounded-full appearance-none bg-stone-200 dark:bg-ink-700 accent-brand-green min-h-[24px]"
                aria-valuetext={`${pct} percent${targetCents !== null ? `, ${fmtCentsRound(targetCents)} per month` : ""}`}
              />
            </div>
          ) : (
            <div className="mb-6">
              <label htmlFor="pyf-fixed" className={labelCls}>I want to save this much per month</label>
              <input
                id="pyf-fixed"
                inputMode="decimal"
                placeholder="$0.00"
                value={fixedStr}
                onChange={(e) => setFixedStr(e.target.value)}
                className={`${inputCls} text-lg font-semibold`}
              />
              {/* Suggested chips: 10/15/20% of income as dollar amounts */}
              {incomeCents !== null && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {SUGGESTED_PCTS.map((p) => {
                    const cents = Math.round((incomeCents * p) / 100);
                    const active = parseDollars(fixedStr) === cents;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setFixedStr((cents / 100).toFixed(2))}
                        aria-pressed={active}
                        className={`px-3 py-2 rounded-full text-xs font-semibold border min-h-[36px] transition-colors ${
                          active
                            ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                            : "bg-white dark:bg-ink-800 border-stone-200 dark:border-white/8 text-gray-600 dark:text-ink-50/80 hover:border-brand-green"
                        }`}
                      >
                        {fmtCentsRound(cents)} ({p}%)
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* The whole method in one number */}
          <div className="rounded-xl bg-off-white dark:bg-ink-750 p-5 mb-6" aria-live="polite">
            <div className="flex items-baseline justify-between mb-1">
              <span className="text-sm text-gray-500 dark:text-ink-50/65">You&apos;ll save:</span>
              <span className="text-base font-bold text-brand-green dark:text-emerald-400 tabular-nums">
                {targetCents !== null ? `${fmtCentsRound(targetCents)}/month` : "—"}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-gray-500 dark:text-ink-50/65">Available to spend:</span>
              <span className="text-3xl font-bold text-brand-black dark:text-ink-50 tabular-nums">
                {availableCents !== null ? `${fmtCentsRound(availableCents)}/month` : "—"}
              </span>
            </div>
          </div>

          <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed mb-6">
            You don&apos;t need to track categories. Just make sure your savings transfer happens
            on payday — then spend the rest however you like.
          </p>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void saveTarget()}
              disabled={saving || !targetValid}
              className={primaryBtnCls}
            >
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 4: summary ── */}
      {step === 3 && (
        <div>
          {firstSetup && <div className="text-4xl mb-2" aria-hidden="true">🎉</div>}
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
            {firstSetup ? "You're all set — your plan is ready" : "Your plan is set"}
          </h1>
          {firstSetup && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-2">
              That&apos;s everything. Your dashboard is ready, and a quick checklist there will
              help you finish up — like connecting a bank or setting a savings goal.
            </p>
          )}

          <dl className="space-y-3 my-6">
            <div className="flex items-baseline justify-between">
              <dt className="text-sm text-gray-500 dark:text-ink-50/65">Monthly income</dt>
              <dd className="text-base font-semibold text-brand-black dark:text-ink-50 tabular-nums">
                {incomeCents !== null ? fmtCentsRound(incomeCents) : "—"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between">
              <dt className="text-sm text-gray-500 dark:text-ink-50/65">You save first</dt>
              <dd className="text-base font-bold text-brand-green dark:text-emerald-400 tabular-nums">
                {targetCents !== null ? fmtCentsRound(targetCents) : "—"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between border-t border-stone-100 dark:border-white/8 pt-3">
              <dt className="text-sm font-semibold text-brand-black dark:text-ink-50">Available to spend</dt>
              <dd className="text-3xl font-bold text-brand-black dark:text-ink-50 tabular-nums">
                {availableCents !== null ? fmtCentsRound(availableCents) : "—"}
              </dd>
            </div>
          </dl>

          <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-4">
            Every time you get paid, move {targetCents !== null ? fmtCentsRound(targetCents) : "your savings"} to
            savings first. The rest is yours to spend — no tracking required.
          </p>

          {/* Gentle nudge (not a blocker) when the target is under 10% */}
          {targetPctOfIncome !== null && targetPctOfIncome < 10 && (
            <p className="text-xs text-amber-800 dark:text-brand-gold-light rounded-xl bg-amber-50 dark:bg-ink-750 border border-amber-200 dark:border-white/8 p-3 mb-4">
              Most financial coaches suggest saving at least 10% of income. You can adjust this
              anytime from your settings.
            </p>
          )}

          {coachConnected && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
              Your coach can see your savings target and spending in real time.
            </p>
          )}

          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setStep(2)} className={secondaryBtnCls}>
              ← Adjust target
            </button>
            <button type="button" onClick={() => void finish()} disabled={saving} className={primaryBtnCls}>
              {saving ? "Finishing…" : "Go to my dashboard"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

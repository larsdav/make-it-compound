"use client";

/**
 * Guided envelope setup flow — 4 screens with internal step state (no URL
 * params): connect accounts → income → envelopes → summary. Talks to the
 * /api/onboarding/envelope/* routes (the same surface mobile consumes).
 *
 * Unlike zero-based, envelopes do NOT need to sum to income — the running
 * "left unfunded" readout is ADVISORY only (envelopes are spending limits,
 * not a full allocation). The strict-carry mechanic (leftovers AND
 * overspending carry forward) is explained on the summary screen so users
 * know what they signed up for.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { fmtCentsRound } from "@/lib/format";
import { ENVELOPE_DEFAULT_ENVELOPES } from "@/lib/budget-methods/defaults";
import { CUSTOM_COLOR_RAMPS } from "@/lib/budget-methods/types";
import type { EnvelopeSetupStateResponse } from "@/schemas/api/responses";

const STEPS = ["Accounts", "Income", "Envelopes", "Summary"] as const;

const cardCls   = "w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8";
const inputCls  = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls  = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls   = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

/** Color-ramp key → swatch class (brand families remapped in globals.css —
 *  never a hex value in a component). */
const RAMP_DOT: Record<string, string> = {
  teal:   "bg-teal-500",
  amber:  "bg-amber-500",
  coral:  "bg-rose-400",
  purple: "bg-purple-500",
  pink:   "bg-pink-400",
  blue:   "bg-blue-500",
  green:  "bg-emerald-500",
  gray:   "bg-stone-400",
};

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

interface EnvelopeDraft {
  key:       string;
  name:      string;
  color:     string;
  amountStr: string;
  enabled:   boolean;
}

function defaultDrafts(): EnvelopeDraft[] {
  return ENVELOPE_DEFAULT_ENVELOPES.map(({ name, color }) => ({
    key:       name,
    name,
    color,
    amountStr: "",
    enabled:   true,
  }));
}

export default function EnvelopeFlow({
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
  const [drafts, setDrafts] = useState<EnvelopeDraft[]>(defaultDrafts);
  const [newEnv, setNewEnv] = useState({ name: "", color: "green" });
  const resumeRequested = useRef(false);

  // Resume: merge any previously-saved envelopes over the defaults.
  useEffect(() => {
    if (resumeRequested.current) return;
    resumeRequested.current = true;
    fetch("/api/onboarding/envelope/envelopes")
      .then((r) => (r.ok ? (r.json() as Promise<EnvelopeSetupStateResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (data.envelopes.length === 0) return;
        setDrafts(() => {
          const saved = [...data.envelopes].sort((a, b) => a.sortOrder - b.sortOrder);
          const savedNames = new Set(saved.map((e) => e.name));
          const savedDrafts: EnvelopeDraft[] = saved.map((e) => ({
            key:       e.name,
            name:      e.name,
            color:     e.color ?? "green",
            amountStr: (e.monthlyFundingCents / 100).toFixed(2),
            enabled:   true,
          }));
          const untouchedDefaults = defaultDrafts()
            .filter((d) => !savedNames.has(d.name))
            .map((d) => ({ ...d, enabled: false }));
          return [...savedDrafts, ...untouchedDefaults];
        });
      })
      .catch((e: unknown) => {
        logClientError("envelope.resume_failed", e, { module: "onboarding.envelope" });
      });
  }, []);

  const fundedCents = useMemo(
    () => drafts.filter((d) => d.enabled).reduce((sum, d) => sum + (parseDollars(d.amountStr) ?? 0), 0),
    [drafts],
  );
  const unfundedCents = (incomeCents ?? 0) - fundedCents;
  const enabled = drafts.filter((d) => d.enabled);
  const canSave = enabled.length > 0 && enabled.some((d) => (parseDollars(d.amountStr) ?? 0) > 0);

  // ── Screen 2 actions ──
  async function saveIncome() {
    const cents = parseDollars(incomeStr);
    if (cents === null || cents <= 0) {
      setError("Enter your monthly take-home pay to continue.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/envelope/income", { monthlyIncomeCents: cents });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setIncomeCents(cents);
    setStep(2);
  }

  // ── Screen 3 actions ──
  function toggle(key: string) {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, enabled: !d.enabled } : d)));
  }

  function setAmount(key: string, amountStr: string) {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, amountStr } : d)));
  }

  function addCustom() {
    const name = newEnv.name.trim();
    if (!name) return;
    if (drafts.some((d) => d.key === name)) return;
    setDrafts((prev) => [...prev, { key: name, name, color: newEnv.color, amountStr: "", enabled: true }]);
    setNewEnv((p) => ({ ...p, name: "" }));
  }

  async function saveEnvelopes() {
    if (!canSave) return;
    const payload = enabled.map((d, i) => ({
      name:                d.name,
      color:               d.color,
      monthlyFundingCents: parseDollars(d.amountStr) ?? 0,
      sortOrder:           i,
    }));
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/envelope/envelopes", { envelopes: payload });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setStep(3);
  }

  // ── Screen 4 actions ──
  async function finish() {
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/envelope/complete", {});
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
            Link your bank so we can match your spending to your envelopes automatically.
            Your credentials never touch our servers.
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
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">What do you take home each month?</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            This is the pool your envelopes get funded from.
          </p>
          <label htmlFor="env-income" className={labelCls}>Monthly take-home (after taxes)</label>
          <input
            id="env-income"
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

      {/* ── Screen 3: envelopes ── */}
      {step === 2 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Fund your envelopes</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Give each envelope a monthly amount. Whatever you don&apos;t spend stays in the
            envelope for next month — and if you overspend, the envelope starts next month
            in the hole. Uncheck what you don&apos;t need, add what&apos;s missing.
          </p>

          <ul className="space-y-2 mb-6">
            {drafts.map((d) => (
              <li key={d.key} className="flex items-center gap-3 rounded-xl border border-stone-200 dark:border-white/5 px-3 py-2">
                <input
                  id={`env-on-${d.key}`}
                  type="checkbox"
                  checked={d.enabled}
                  onChange={() => toggle(d.key)}
                  className="h-5 w-5 rounded accent-brand-green"
                />
                <span className={`h-3 w-3 rounded-full shrink-0 ${RAMP_DOT[d.color] ?? RAMP_DOT.green}`} aria-hidden />
                <label
                  htmlFor={`env-on-${d.key}`}
                  className={`flex-1 min-w-0 text-sm truncate ${d.enabled ? "text-brand-black dark:text-ink-50" : "text-gray-400 dark:text-ink-50/45 line-through"}`}
                >
                  {d.name}
                </label>
                <div className="w-28">
                  <label className="sr-only" htmlFor={`env-amt-${d.key}`}>Monthly funding for {d.name}</label>
                  <input
                    id={`env-amt-${d.key}`}
                    inputMode="decimal"
                    placeholder="$0"
                    value={d.amountStr}
                    disabled={!d.enabled}
                    onChange={(e) => setAmount(d.key, e.target.value)}
                    className={`${inputCls} text-right disabled:opacity-40`}
                  />
                </div>
              </li>
            ))}
          </ul>

          {/* Add custom envelope */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6">
            <p className={labelCls}>Add envelope</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                aria-label="Envelope name"
                placeholder="Name (e.g. Coffee)"
                value={newEnv.name}
                onChange={(e) => setNewEnv((p) => ({ ...p, name: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustom(); } }}
                className={inputCls}
              />
              <select
                aria-label="Envelope color"
                value={newEnv.color}
                onChange={(e) => setNewEnv((p) => ({ ...p, color: e.target.value }))}
                className={`${inputCls} sm:w-36`}
              >
                {CUSTOM_COLOR_RAMPS.map((c) => (
                  <option key={c} value={c}>{c.charAt(0).toUpperCase() + c.slice(1)}</option>
                ))}
              </select>
              <button type="button" onClick={addCustom} className={secondaryBtnCls}>＋ Add</button>
            </div>
          </div>

          {/* Advisory funding readout — envelopes don't have to sum to income */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6 space-y-1 text-sm">
            <p className="flex justify-between text-gray-500 dark:text-ink-50/65">
              <span>Income</span><strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(incomeCents ?? 0)}</strong>
            </p>
            <p className="flex justify-between text-gray-500 dark:text-ink-50/65">
              <span>Funded</span><strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(fundedCents)}</strong>
            </p>
            <p className={`flex justify-between font-semibold ${unfundedCents >= 0 ? "text-gray-600 dark:text-ink-50/80" : "text-amber-600 dark:text-gold-light"}`}>
              <span>{unfundedCents >= 0 ? "Left unfunded" : "Funded beyond income"}</span>
              <span>{fmtCentsRound(Math.abs(unfundedCents))}</span>
            </p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 pt-1">
              {unfundedCents >= 0
                ? "Unfunded income isn't tracked by envelopes — that's fine. Bills and savings can live outside them."
                : "You've funded more than your income — a carried-over surplus can cover it, but double-check the amounts."}
            </p>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void saveEnvelopes()}
              disabled={saving || !canSave}
              className={primaryBtnCls}
              title={canSave ? undefined : "Fund at least one envelope to continue"}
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
            {firstSetup ? "You're all set — your envelopes are funded" : "Your envelopes are funded"}
          </h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            {fmtCentsRound(fundedCents)} across {enabled.length} envelopes each month.
            Leftovers roll forward; overspending does too — that running balance is the
            whole method.
            {firstSetup && " Your dashboard is ready, and a quick checklist there will help you finish up."}
          </p>

          <ul className="space-y-1.5 mb-6">
            {enabled.map((d) => (
              <li key={d.key} className="flex items-center justify-between rounded-xl border border-stone-200 dark:border-white/5 px-4 py-2.5 text-sm">
                <span className="flex items-center gap-2 min-w-0">
                  <span className={`h-3 w-3 rounded-full shrink-0 ${RAMP_DOT[d.color] ?? RAMP_DOT.green}`} aria-hidden />
                  <span className="text-brand-black dark:text-ink-50 truncate">{d.name}</span>
                </span>
                <span className="font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(parseDollars(d.amountStr) ?? 0)}/mo</span>
              </li>
            ))}
          </ul>

          {coachConnected && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
              Your coach will be notified that your plan is ready to review.
            </p>
          )}

          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setStep(2)} className={secondaryBtnCls}>
              ← Adjust envelopes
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

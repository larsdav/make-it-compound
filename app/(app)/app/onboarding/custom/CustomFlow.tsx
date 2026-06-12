"use client";

/**
 * Guided custom-method setup flow — 5 screens with internal step state:
 * connect accounts → income → introduction (the coach's own framing) →
 * bucket allocations → summary. Talks to the /api/onboarding/custom/* routes
 * (the same surface mobile will consume).
 *
 * Allocation rule mirrors the server: when every bucket is targeted (fixed
 * or percentage) the targets must sum to exactly the income; with any
 * untargeted bucket a positive remainder is allowed (it becomes the
 * dashboard's "unallocated" virtual bucket) but over-allocation is not.
 * Completion snapshots the coach's template server-side — edits the coach
 * makes afterwards don't change this client's setup.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { fmtCentsRound } from "@/lib/format";
import type { CustomColorRampWire, CustomSetupStateResponse, CustomTemplateBucketWire } from "@/schemas/api/responses";

const STEPS = ["Accounts", "Income", "Your plan", "Buckets", "Summary"] as const;

const cardCls   = "w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8";
const inputCls  = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls  = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls   = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

/** Design-system ramp → Tailwind families (matches the coach builder). */
const RAMP_DOT: Record<CustomColorRampWire, string> = {
  teal:   "bg-teal-500",
  amber:  "bg-amber-500",
  coral:  "bg-rose-400",
  purple: "bg-purple-500",
  pink:   "bg-pink-500",
  blue:   "bg-sky-500",
  green:  "bg-emerald-500",
  gray:   "bg-stone-400",
};

function parseDollars(value: string): number | null {
  const n = parseFloat(value.replace(/[$,]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; code?: string; error?: string }> {
  try {
    const res = await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
    return { ok: false, code: data?.code, error: data?.error };
  } catch {
    return { ok: false };
  }
}

/** Coach's target for a bucket derived against the client's income. */
function coachTargetCents(b: CustomTemplateBucketWire, incomeCents: number | null): number | null {
  if (b.targetType === "fixed_amount") return b.targetValue;
  if (b.targetType === "percentage" && incomeCents !== null && b.targetValue !== null) {
    return Math.round((incomeCents * b.targetValue) / 100);
  }
  return null;
}

export default function CustomFlow({
  hasPlaid,
  initialIncomeCents,
  incomeSyncedFromProfile = false,
  firstSetup = false,
}: {
  hasPlaid: boolean;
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

  // ── Template (screens 3–5 data) ──
  const [state, setState] = useState<CustomSetupStateResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const requested = useRef(false);

  // ── Screen 2 state ──
  const [incomeStr, setIncomeStr] = useState(
    initialIncomeCents !== null ? (initialIncomeCents / 100).toFixed(2) : "",
  );
  const [incomeCents, setIncomeCents] = useState<number | null>(initialIncomeCents);

  // ── Screen 4 state: per-bucket $ target drafts (dollars strings) ──
  const [targetStrs, setTargetStrs] = useState<Record<string, string>>({});

  useEffect(() => {
    if (requested.current) return;
    requested.current = true;
    fetch("/api/onboarding/custom/template")
      .then((r) => (r.ok ? (r.json() as Promise<CustomSetupStateResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        setState(data);
        // Prefill: saved targets > coach values.
        const saved = new Map(data.existingTargets.map((t) => [t.bucketId, t.targetValueCents]));
        const next: Record<string, string> = {};
        for (const b of data.buckets) {
          const cents = saved.get(b.id) ?? coachTargetCents(b, data.monthlyIncomeCents ?? initialIncomeCents);
          next[b.id] = cents !== null ? (cents / 100).toFixed(2) : "";
        }
        setTargetStrs(next);
      })
      .catch((e: unknown) => {
        setLoadFailed(true);
        logClientError("custom.template_load_failed", e, { module: "onboarding.custom" });
      });
  }, [initialIncomeCents]);

  const buckets = useMemo(
    () => (state?.buckets ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder),
    [state],
  );
  const allTargeted = buckets.length > 0 && buckets.every((b) => b.targetType !== "untargeted");

  const targetCentsByBucket = useMemo(() => {
    const out = new Map<string, number | null>();
    for (const b of buckets) {
      const raw = targetStrs[b.id] ?? "";
      out.set(b.id, raw.trim() === "" ? null : parseDollars(raw));
    }
    return out;
  }, [buckets, targetStrs]);

  const assignedCents = [...targetCentsByBucket.values()].reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const remainingCents = incomeCents !== null ? incomeCents - assignedCents : null;
  const allocationsValid =
    buckets.every((b) => {
      const v = targetCentsByBucket.get(b.id) ?? null;
      if (b.targetType === "untargeted") return v === null || v >= 0;
      return v !== null && v >= 0;
    }) &&
    (remainingCents === null || (allTargeted ? remainingCents === 0 : remainingCents >= 0));

  // ── Screen 2 actions ──
  async function saveIncome() {
    const cents = parseDollars(incomeStr);
    if (cents === null || cents <= 0) {
      setError("Enter your monthly take-home pay to continue.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/custom/income", { monthlyIncomeCents: cents });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setIncomeCents(cents);
    // Re-derive percentage-bucket prefills that depended on income.
    setTargetStrs((prev) => {
      const next = { ...prev };
      for (const b of buckets) {
        if (b.targetType === "percentage" && (prev[b.id] ?? "") === "") {
          const c = coachTargetCents(b, cents);
          if (c !== null) next[b.id] = (c / 100).toFixed(2);
        }
      }
      return next;
    });
    setStep(2);
  }

  // ── Screen 5 actions ──
  async function finish() {
    setSaving(true);
    setError(null);
    const targets = buckets
      .map((b) => ({ bucketId: b.id, targetValueCents: targetCentsByBucket.get(b.id) ?? null }))
      .filter((t): t is { bucketId: string; targetValueCents: number } => t.targetValueCents !== null);
    const res = await postJson("/api/onboarding/custom/complete", { targets });
    setSaving(false);
    if (!res.ok) {
      setError(
        res.code === "allocation_mismatch" || res.code === "targets_invalid"
          ? res.error ?? GENERIC_ERRORS.unreachable
          : GENERIC_ERRORS.unreachable,
      );
      return;
    }
    router.push("/app");
  }

  if (loadFailed) {
    return (
      <div className={cardCls}>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your coach&apos;s plan right now.{" "}
          <button type="button" onClick={() => location.reload()} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
            Try again
          </button>
        </p>
      </div>
    );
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
            Link your bank so we can sort your spending into your coach&apos;s buckets automatically.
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
            Your coach&apos;s plan splits this across their buckets.
          </p>
          <label htmlFor="custom-income" className={labelCls}>Monthly take-home (after taxes)</label>
          <input
            id="custom-income"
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

      {/* ── Screen 3: introduction (the coach's own framing) ── */}
      {step === 2 && (
        <div>
          {state === null ? (
            <div className="space-y-3" role="status" aria-label="Loading your coach's plan">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-10 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
              ))}
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
                Your coach uses {state.templateName}
              </h1>
              {state.templateDescription && (
                <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5 whitespace-pre-line">
                  {state.templateDescription}
                </p>
              )}
              <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
                Here&apos;s how it works
              </p>
              <ul className="space-y-2 mb-8">
                {buckets.map((b) => (
                  <li key={b.id} className="flex items-start gap-2 text-sm">
                    <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${RAMP_DOT[b.colorRamp]}`} aria-hidden />
                    <span className="text-brand-black dark:text-ink-50">
                      <strong>{b.name}</strong>
                      {b.description && <span className="text-gray-500 dark:text-ink-50/65"> — {b.description}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex justify-end">
                <button type="button" onClick={() => setStep(3)} className={primaryBtnCls}>
                  Set my targets
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Screen 4: bucket allocations ── */}
      {step === 3 && state !== null && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Set your bucket targets</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Your coach&apos;s suggested targets are filled in — adjust them to fit your month.
          </p>

          <div className="space-y-4 mb-6">
            {buckets.map((b) => {
              const coachCents = coachTargetCents(b, incomeCents);
              return (
                <section key={b.id} className="rounded-xl border border-stone-200 dark:border-white/5 p-4">
                  <p className="text-base font-bold text-brand-black dark:text-ink-50 flex items-center gap-2 mb-0.5">
                    <span className={`h-2.5 w-2.5 rounded-full ${RAMP_DOT[b.colorRamp]}`} aria-hidden />
                    {b.name}
                  </p>
                  {b.description && (
                    <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-2">{b.description}</p>
                  )}
                  <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-2">
                    {b.targetType === "fixed_amount" && b.targetValue !== null && (
                      <>Coach&apos;s target: {fmtCentsRound(b.targetValue)}/mo</>
                    )}
                    {b.targetType === "percentage" && b.targetValue !== null && (
                      <>Coach&apos;s target: {b.targetValue}% of income{coachCents !== null && <> ({fmtCentsRound(coachCents)}/mo)</>}</>
                    )}
                    {b.targetType === "untargeted" && <>No target required — set one if you want.</>}
                  </p>
                  <label htmlFor={`target-${b.id}`} className="sr-only">Monthly target for {b.name}</label>
                  <input
                    id={`target-${b.id}`}
                    inputMode="decimal"
                    placeholder={b.targetType === "untargeted" ? "Optional" : "$0.00"}
                    value={targetStrs[b.id] ?? ""}
                    onChange={(e) => setTargetStrs((prev) => ({ ...prev, [b.id]: e.target.value }))}
                    className={inputCls}
                  />
                </section>
              );
            })}
          </div>

          {/* Running total */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6 space-y-1 text-sm">
            <p className="flex justify-between text-gray-500 dark:text-ink-50/65">
              <span>Income</span>
              <span className="font-semibold text-brand-black dark:text-ink-50">
                {incomeCents !== null ? fmtCentsRound(incomeCents) : "—"}
              </span>
            </p>
            <p className="flex justify-between text-gray-500 dark:text-ink-50/65">
              <span>Total assigned</span>
              <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(assignedCents)}</span>
            </p>
            {remainingCents !== null && (
              <p className="flex justify-between font-semibold">
                <span className="text-gray-500 dark:text-ink-50/65">
                  {allTargeted ? "Remaining (must reach $0)" : "Remaining (stays unallocated)"}
                </span>
                <span
                  className={
                    remainingCents < 0
                      ? "text-rose-600 dark:text-rose-400"
                      : remainingCents === 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : allTargeted
                          ? "text-amber-700 dark:text-brand-gold-light"
                          : "text-emerald-600 dark:text-emerald-400"
                  }
                >
                  {fmtCentsRound(remainingCents)}
                </span>
              </p>
            )}
          </div>

          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setStep(2)} className={secondaryBtnCls}>← Back</button>
            <button
              type="button"
              onClick={() => setStep(4)}
              disabled={!allocationsValid}
              className={primaryBtnCls}
              title={allocationsValid ? undefined : allTargeted ? "Targets must add up to exactly your income" : "Targets can't exceed your income"}
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 5: summary ── */}
      {step === 4 && state !== null && (
        <div>
          {firstSetup && <div className="text-4xl mb-2" aria-hidden="true">🎉</div>}
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
            {firstSetup ? "You're all set — your plan is ready" : "Your plan is ready"}
          </h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            {state.templateName}, set up with your coach
            {state.coachName ? ` ${state.coachName}` : ""}.
            {firstSetup && " Your dashboard is ready, and a quick checklist there will help you finish up."}
          </p>

          <div className="grid sm:grid-cols-2 gap-3 mb-6">
            {buckets.map((b) => {
              const cents = targetCentsByBucket.get(b.id) ?? null;
              return (
                <div key={b.id} className="rounded-xl border border-stone-200 dark:border-white/5 p-4">
                  <p className="text-sm font-bold text-brand-black dark:text-ink-50 flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${RAMP_DOT[b.colorRamp]}`} aria-hidden />
                    {b.name}
                  </p>
                  <p className="text-lg font-bold text-brand-black dark:text-ink-50 mt-1">
                    {cents !== null ? fmtCentsRound(cents) : "No target"}
                  </p>
                  <p className="text-xs text-gray-400 dark:text-ink-50/45">0% used — tracking starts now</p>
                </div>
              );
            })}
          </div>

          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6 flex items-center gap-2">
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-green/10 text-brand-green dark:bg-emerald-400/10 dark:text-emerald-400">
              Coach plan
            </span>
            Your coach will be notified that your plan is ready to review.
          </p>

          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setStep(3)} className={secondaryBtnCls}>← Adjust targets</button>
            <button type="button" onClick={() => void finish()} disabled={saving} className={primaryBtnCls}>
              {saving ? "Finishing…" : "Go to my dashboard"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

/**
 * Guided 50/30/20 setup flow — 5 screens with internal step state (no URL
 * params): connect accounts → income → percentages → category examples →
 * summary. Talks to the /api/onboarding/fifty-thirty-twenty/* routes (the
 * same surface mobile will consume).
 *
 * Percentages are INTEGERS that always sum to exactly 100: moving one slider
 * redistributes the delta proportionally across the other two with a
 * rounding fix-up, so the server's `percentages_invalid` check can never
 * trip from float drift. Dollar readouts are derived from income × pct —
 * never stored.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { fmtCentsRound } from "@/lib/format";
import { redistributePercentages } from "@/lib/budget-methods/fifty-thirty-twenty/percentages";
import type { FiftyThirtyTwentyBucketWire, FiftyThirtyTwentySetupStateResponse } from "@/schemas/api/responses";

const STEPS = ["Accounts", "Income", "Split", "Categories", "Summary"] as const;
const BUCKETS = ["needs", "wants", "savings"] as const;
type Bucket = FiftyThirtyTwentyBucketWire;

const cardCls   = "w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8";
const inputCls  = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls  = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls   = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

const BUCKET_LABEL: Record<Bucket, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings & debt",
};

const BUCKET_HELP: Record<Bucket, string> = {
  needs:   "Housing, utilities, groceries, transportation, minimum debt payments.",
  wants:   "Dining out, entertainment, hobbies, non-essential shopping.",
  savings: "Emergency fund, retirement, debt payoff beyond minimums.",
};

/** Semantic per-bucket accents (not the Plan Ahead three-bucket palette —
 *  that one is method-specific by contract). */
const BUCKET_ACCENT: Record<Bucket, { stroke: string; bg: string; text: string }> = {
  needs:   { stroke: "stroke-brand-green dark:stroke-emerald-400", bg: "bg-brand-green dark:bg-emerald-400",  text: "text-brand-green dark:text-emerald-400" },
  wants:   { stroke: "stroke-amber-500",                           bg: "bg-amber-500",                        text: "text-amber-700 dark:text-amber-400" },
  savings: { stroke: "stroke-sky-500",                             bg: "bg-sky-500",                          text: "text-sky-700 dark:text-sky-400" },
};

const PRESETS: Array<{ label: string; needs: number; wants: number; savings: number }> = [
  { label: "Classic 50/30/20",        needs: 50, wants: 30, savings: 20 },
  { label: "Aggressive saver 60/20/20", needs: 60, wants: 20, savings: 20 },
  { label: "Debt focus 50/20/30",     needs: 50, wants: 20, savings: 30 },
];

const DEFAULT_CATEGORIES: Record<Bucket, string[]> = {
  needs: [
    "Rent", "Mortgage", "Utilities", "Groceries", "Gas", "Insurance",
    "Minimum debt payments", "Health insurance",
  ],
  wants: [
    "Dining out", "Entertainment", "Subscriptions", "Hobbies", "Travel",
    "Clothing", "Gifts",
  ],
  savings: [
    "Emergency fund", "Retirement contribution", "Investment",
    "Extra debt payment", "Goal savings",
  ],
};

type Percentages = Record<Bucket, number>;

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

interface CategoryDraft {
  key: string;
  name: string;
  bucket: Bucket;
}

function defaultCategoryDrafts(): CategoryDraft[] {
  return BUCKETS.flatMap((bucket) =>
    DEFAULT_CATEGORIES[bucket].map((name) => ({ key: `${bucket}:${name}`, name, bucket })),
  );
}

/** Target ring for the summary screen: ring filled to the bucket's share of
 *  income with the derived dollar amount centered. */
function TargetRing({ bucket, pct, cents }: { bucket: Bucket; pct: number; cents: number | null }) {
  const R = 42;
  const C = 2 * Math.PI * R;
  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 100 100"
        className="h-24 w-24"
        role="img"
        aria-label={`${BUCKET_LABEL[bucket]}: ${pct}% of income${cents !== null ? `, ${fmtCentsRound(cents)} per month` : ""}`}
      >
        <circle cx="50" cy="50" r={R} fill="none" strokeWidth="10" className="stroke-stone-200 dark:stroke-ink-700" />
        <circle
          cx="50" cy="50" r={R} fill="none" strokeWidth="10" strokeLinecap="round"
          className={BUCKET_ACCENT[bucket].stroke}
          strokeDasharray={C}
          strokeDashoffset={C * (1 - pct / 100)}
          transform="rotate(-90 50 50)"
        />
        <text x="50" y="48" textAnchor="middle" className="fill-current text-brand-black dark:text-ink-50" fontSize="15" fontWeight="700">
          {cents !== null ? fmtCentsRound(cents) : `${pct}%`}
        </text>
        <text x="50" y="64" textAnchor="middle" className="fill-current text-gray-500 dark:text-ink-50/65" fontSize="11">
          {pct}%
        </text>
      </svg>
      <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 mt-1">{BUCKET_LABEL[bucket]}</span>
    </div>
  );
}

export default function FiftyThirtyTwentyFlow({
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
  const [pcts, setPcts] = useState<Percentages>({ needs: 50, wants: 30, savings: 20 });

  // ── Screen 4 state ──
  const [drafts, setDrafts] = useState<CategoryDraft[]>(defaultCategoryDrafts);
  const [newCat, setNewCat] = useState<{ name: string; bucket: Bucket }>({ name: "", bucket: "needs" });
  const resumeRequested = useRef(false);

  // Resume: restore saved percentages + categories over the defaults.
  useEffect(() => {
    if (resumeRequested.current) return;
    resumeRequested.current = true;
    fetch("/api/onboarding/fifty-thirty-twenty/categories")
      .then((r) => (r.ok ? (r.json() as Promise<FiftyThirtyTwentySetupStateResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (data.needsTargetPct + data.wantsTargetPct + data.savingsTargetPct === 100) {
          setPcts({ needs: data.needsTargetPct, wants: data.wantsTargetPct, savings: data.savingsTargetPct });
        }
        if (data.categories.length > 0) {
          setDrafts(
            [...data.categories]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((c) => ({ key: `${c.bucket}:${c.name}`, name: c.name, bucket: c.bucket })),
          );
        }
      })
      .catch((e: unknown) => {
        logClientError("fifty_thirty_twenty.resume_failed", e, { module: "onboarding.fifty-thirty-twenty" });
      });
  }, []);

  const sum = pcts.needs + pcts.wants + pcts.savings;
  const targetCents = useMemo(
    () => (bucket: Bucket): number | null =>
      incomeCents !== null ? Math.round((incomeCents * pcts[bucket]) / 100) : null,
    [incomeCents, pcts],
  );
  const activePreset = PRESETS.find(
    (p) => p.needs === pcts.needs && p.wants === pcts.wants && p.savings === pcts.savings,
  );

  // ── Screen 2 actions ──
  async function saveIncome() {
    const cents = parseDollars(incomeStr);
    if (cents === null || cents <= 0) {
      setError("Enter your monthly take-home pay to continue.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/fifty-thirty-twenty/income", { monthlyIncomeCents: cents });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setIncomeCents(cents);
    setStep(2);
  }

  // ── Screen 3 actions ──
  async function savePercentages() {
    if (sum !== 100) {
      setError("Your three percentages need to add up to exactly 100.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/fifty-thirty-twenty/percentages", {
      needsPct:   pcts.needs,
      wantsPct:   pcts.wants,
      savingsPct: pcts.savings,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.code === "percentages_invalid"
        ? "Your three percentages need to add up to exactly 100."
        : GENERIC_ERRORS.unreachable);
      return;
    }
    setStep(3);
  }

  // ── Screen 4 actions ──
  function removeCategory(key: string) {
    setDrafts((prev) => prev.filter((d) => d.key !== key));
  }

  function moveCategory(key: string, bucket: Bucket) {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, bucket } : d)));
  }

  function addCustom() {
    const name = newCat.name.trim();
    if (!name) return;
    const key = `${newCat.bucket}:${name}`;
    if (drafts.some((d) => d.key === key)) return;
    setDrafts((prev) => [...prev, { key, name, bucket: newCat.bucket }]);
    setNewCat((p) => ({ ...p, name: "" }));
  }

  async function saveCategories() {
    if (drafts.length === 0) {
      setError("Keep at least one example category — they teach the app how to sort your spending.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/fifty-thirty-twenty/categories", {
      categories: drafts.map((d, i) => ({ bucket: d.bucket, name: d.name, sortOrder: i })),
    });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setStep(4);
  }

  // ── Screen 5 actions ──
  async function finish() {
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/fifty-thirty-twenty/complete", {});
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
            Link your bank so we can sort your spending into needs, wants, and savings automatically.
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
            We&apos;ll split this across your three buckets.
          </p>
          <label htmlFor="ftt-income" className={labelCls}>Monthly take-home (after taxes)</label>
          <input
            id="ftt-income"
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

      {/* ── Screen 3: percentages ── */}
      {step === 2 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Pick your split</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            The classic rule is 50/30/20, but make it yours — move one slider and the other two rebalance to keep the total at 100%.
          </p>

          {/* Presets */}
          <div className="flex flex-wrap gap-2 mb-6">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setPcts({ needs: p.needs, wants: p.wants, savings: p.savings })}
                aria-pressed={activePreset?.label === p.label}
                className={`px-3 py-2 rounded-full text-xs font-semibold border min-h-[36px] transition-colors ${
                  activePreset?.label === p.label
                    ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                    : "bg-white dark:bg-ink-800 border-stone-200 dark:border-white/8 text-gray-600 dark:text-ink-50/80 hover:border-brand-green"
                }`}
              >
                {p.label}
              </button>
            ))}
            <span
              className={`px-3 py-2 rounded-full text-xs font-semibold border min-h-[36px] inline-flex items-center ${
                activePreset
                  ? "border-transparent text-gray-400 dark:text-ink-50/45"
                  : "bg-stone-100 dark:bg-ink-750 border-stone-200 dark:border-white/8 text-gray-600 dark:text-ink-50/80"
              }`}
            >
              Custom
            </span>
          </div>

          {/* Sliders */}
          <div className="space-y-6 mb-6">
            {BUCKETS.map((bucket) => {
              const cents = targetCents(bucket);
              return (
                <div key={bucket}>
                  <div className="flex items-baseline justify-between mb-1">
                    <label htmlFor={`ftt-slider-${bucket}`} className="text-sm font-bold text-brand-black dark:text-ink-50">
                      {BUCKET_LABEL[bucket]}
                      <span className={`ml-2 ${BUCKET_ACCENT[bucket].text}`}>{pcts[bucket]}%</span>
                    </label>
                    {cents !== null && (
                      <span className="text-sm font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(cents)}/mo</span>
                    )}
                  </div>
                  <input
                    id={`ftt-slider-${bucket}`}
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={pcts[bucket]}
                    onChange={(e) => setPcts((prev) => redistributePercentages(prev, bucket, Number(e.target.value)))}
                    className="w-full h-2 rounded-full appearance-none bg-stone-200 dark:bg-ink-700 accent-brand-green min-h-[24px]"
                    aria-valuetext={`${pcts[bucket]} percent${cents !== null ? `, ${fmtCentsRound(cents)} per month` : ""}`}
                  />
                  <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">{BUCKET_HELP[bucket]}</p>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between">
            <p className={`text-sm font-semibold ${sum === 100 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
              Total: {sum}%
            </p>
            <button
              type="button"
              onClick={() => void savePercentages()}
              disabled={saving || sum !== 100}
              className={primaryBtnCls}
              title={sum === 100 ? undefined : "Percentages must add up to 100"}
            >
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 4: category examples ── */}
      {step === 3 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Confirm your examples</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            These examples teach the app how to sort your spending. Remove what doesn&apos;t apply, add what&apos;s missing, or move items between buckets.
          </p>

          <div className="space-y-4 mb-6">
            {BUCKETS.map((bucket) => {
              const items = drafts.filter((d) => d.bucket === bucket);
              return (
                <section key={bucket} className="rounded-xl border border-stone-200 dark:border-white/5 p-4">
                  <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">
                    <span className={`inline-block h-2 w-2 rounded-full mr-1.5 align-middle ${BUCKET_ACCENT[bucket].bg}`} aria-hidden />
                    {BUCKET_LABEL[bucket]} · {pcts[bucket]}%
                  </p>
                  <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">{BUCKET_HELP[bucket]}</p>
                  {items.length === 0 ? (
                    <p className="text-sm text-gray-400 dark:text-ink-50/45">No examples — add one below.</p>
                  ) : (
                    <ul className="space-y-2">
                      {items.map((d) => (
                        <li key={d.key} className="flex items-center gap-2">
                          <span className="flex-1 min-w-0 text-sm text-brand-black dark:text-ink-50 truncate">{d.name}</span>
                          <label className="sr-only" htmlFor={`ftt-move-${d.key}`}>Bucket for {d.name}</label>
                          <select
                            id={`ftt-move-${d.key}`}
                            value={d.bucket}
                            onChange={(e) => moveCategory(d.key, e.target.value as Bucket)}
                            className="w-36 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-xs text-brand-black dark:text-ink-50 dark:bg-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px]"
                          >
                            {BUCKETS.map((b) => (
                              <option key={b} value={b}>{BUCKET_LABEL[b]}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => removeCategory(d.key)}
                            aria-label={`Remove ${d.name}`}
                            className="text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-rose-600 dark:hover:text-rose-400 px-2 min-h-[36px]"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>

          {/* Add custom example */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6">
            <p className={labelCls}>Add example</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                aria-label="Example name"
                placeholder="Name (e.g. Daycare)"
                value={newCat.name}
                onChange={(e) => setNewCat((p) => ({ ...p, name: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustom(); } }}
                className={inputCls}
              />
              <select
                aria-label="Example bucket"
                value={newCat.bucket}
                onChange={(e) => setNewCat((p) => ({ ...p, bucket: e.target.value as Bucket }))}
                className={`${inputCls} sm:w-44`}
              >
                {BUCKETS.map((b) => (
                  <option key={b} value={b}>{BUCKET_LABEL[b]}</option>
                ))}
              </select>
              <button type="button" onClick={addCustom} className={secondaryBtnCls}>＋ Add</button>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void saveCategories()}
              disabled={saving || drafts.length === 0}
              className={primaryBtnCls}
            >
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 5: summary ── */}
      {step === 4 && (
        <div>
          {firstSetup && <div className="text-4xl mb-2" aria-hidden="true">🎉</div>}
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
            {firstSetup ? "You're all set — your split is ready" : "Your split is ready"}
          </h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            {incomeCents !== null
              ? `${fmtCentsRound(incomeCents)} a month, split ${pcts.needs}/${pcts.wants}/${pcts.savings} across needs, wants, and savings.`
              : `Income split ${pcts.needs}/${pcts.wants}/${pcts.savings} across needs, wants, and savings.`}
            {firstSetup && " Your dashboard is ready, and a quick checklist there will help you finish up."}
          </p>

          <div className="flex items-start justify-around mb-8">
            {BUCKETS.map((bucket) => (
              <TargetRing key={bucket} bucket={bucket} pct={pcts[bucket]} cents={targetCents(bucket)} />
            ))}
          </div>

          {coachConnected && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
              Your coach will be notified that your plan is ready to review.
            </p>
          )}

          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setStep(2)} className={secondaryBtnCls}>
              ← Adjust split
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

"use client";

/**
 * Guided budget-setup flow — 5 screens with internal step state (no URL
 * params): connect accounts → confirm fixed bills → day-to-day budget →
 * sinking funds → summary. Talks to the /api/onboarding/* routes (the same
 * surface a future mobile flow will consume).
 *
 * Copy rule: "fixed bills", "day-to-day spending", and "sinking funds" are
 * fine on screen; the methodology's trademarked name is never shown.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { fmtCentsRound } from "@/lib/format";
import { SUGGESTED_SINKING_FUNDS } from "@/lib/budget-methods/defaults";
import type {
  DaytodayAverageResponse,
  DetectedFixedBillsResponse,
  OnboardingSummaryResponse,
} from "@/schemas/api/responses";

const STEPS = ["Accounts", "Fixed bills", "Day-to-day", "Sinking funds", "Summary"] as const;

const cardCls   = "w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8";
const inputCls  = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls  = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls   = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

function parseDollars(value: string): number | null {
  const n = parseFloat(value.replace(/[$,]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

async function postJson(url: string, body: unknown): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface BillDraft {
  key:          string;
  merchantName: string;
  amountStr:    string;          // dollars, editable
  dueDay:       number | null;
  selected:     boolean;
  confidence:   "high" | "medium" | "manual";
}

interface FundDraft {
  key:        string;
  name:       string;
  monthlyStr: string;
  targetStr:  string;
}

// Shared with the analytics allowlist — see lib/budget-methods/defaults.ts.
const SUGGESTED_FUNDS = SUGGESTED_SINKING_FUNDS;

export default function PlanAheadFlow({
  hasPlaid,
  firstSetup = false,
}: {
  hasPlaid: boolean;
  /** First-ever budget setup (new-user onboarding) — the summary screen is
   *  the whole flow's completion moment and gets the celebration framing. */
  firstSetup?: boolean;
}) {
  const router = useRouter();
  // Screen 1 is skipped automatically when a bank is already connected.
  const [step, setStep] = useState(hasPlaid ? 1 : 0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // ── Screen 2 state ── (null = first fetch in flight; loading is derived)
  const [bills, setBills] = useState<BillDraft[] | null>(null);
  const billsRequested = useRef(false);
  const billsLoading = bills === null;
  const [newBill, setNewBill] = useState({ name: "", amount: "", dueDay: "" });

  // ── Screen 3 state ──
  const [average, setAverage] = useState<DaytodayAverageResponse | null>(null);
  const avgRequested = useRef(false);
  const avgLoading = average === null;
  const [daytodayCents, setDaytodayCents] = useState<number | null>(null);

  // ── Screen 4 state ──
  const [funds, setFunds] = useState<FundDraft[]>([]);
  const [customFund, setCustomFund] = useState("");

  // ── Screen 5 state ──
  const [summary, setSummary] = useState<OnboardingSummaryResponse | null>(null);
  const summaryRequested = useRef(false);
  const summaryLoading = summary === null;
  const [incomeStr, setIncomeStr] = useState("");

  // ── Data loads per step. Each effect only STARTS the fetch (guarded by a
  // ref so re-renders mid-flight don't duplicate it); all setState happens
  // in the async callbacks. ──
  useEffect(() => {
    if (step !== 1 || billsRequested.current) return;
    billsRequested.current = true;
    fetch("/api/onboarding/fixed-bills?include_medium=true")
      .then((r) => (r.ok ? (r.json() as Promise<DetectedFixedBillsResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        setBills(data.bills.map((b) => ({
          key:          b.id,
          merchantName: b.merchantName,
          amountStr:    (b.amountCents / 100).toFixed(2),
          dueDay:       b.inferredDueDay,
          selected:     b.confidence === "high",
          confidence:   b.confidence,
        })));
      })
      .catch((e: unknown) => {
        logClientError("plan_ahead.detect_bills_failed", e, { module: "onboarding.plan-ahead" });
        setBills([]);
      });
  }, [step]);

  useEffect(() => {
    if (step !== 2 || avgRequested.current) return;
    avgRequested.current = true;
    fetch("/api/onboarding/daytoday-average")
      .then((r) => (r.ok ? (r.json() as Promise<DaytodayAverageResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        setAverage(data);
        // Default target: 10% under the 3-month average.
        setDaytodayCents(Math.round(data.averageCents * 0.9));
      })
      .catch((e: unknown) => {
        logClientError("plan_ahead.average_failed", e, { module: "onboarding.plan-ahead" });
        setAverage({ averageCents: 0, monthBreakdown: [] });
        setDaytodayCents(0);
      });
  }, [step]);

  function loadSummary() {
    fetch("/api/onboarding/summary")
      .then((r) => (r.ok ? (r.json() as Promise<OnboardingSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then(setSummary)
      .catch((e: unknown) => logClientError("plan_ahead.summary_failed", e, { module: "onboarding.plan-ahead" }));
  }

  useEffect(() => {
    if (step !== 4 || summaryRequested.current) return;
    summaryRequested.current = true;
    fetch("/api/onboarding/summary")
      .then((r) => (r.ok ? (r.json() as Promise<OnboardingSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then(setSummary)
      .catch((e: unknown) => logClientError("plan_ahead.summary_failed", e, { module: "onboarding.plan-ahead" }));
  }, [step]);

  // ── Screen 2 actions ──
  const selectedTotalCents = useMemo(
    () => (bills ?? []).filter((b) => b.selected).reduce((sum, b) => sum + (parseDollars(b.amountStr) ?? 0), 0),
    [bills],
  );

  function addManualBill() {
    const cents = parseDollars(newBill.amount);
    const day = newBill.dueDay.trim() ? Number(newBill.dueDay) : null;
    if (!newBill.name.trim() || cents === null) return;
    if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) return;
    setBills((prev) => [
      ...(prev ?? []),
      {
        key:          crypto.randomUUID(),
        merchantName: newBill.name.trim(),
        amountStr:    (cents / 100).toFixed(2),
        dueDay:       day,
        selected:     true,
        confidence:   "manual",
      },
    ]);
    setNewBill({ name: "", amount: "", dueDay: "" });
  }

  async function saveBills() {
    const chosen = (bills ?? []).filter((b) => b.selected);
    const payload = chosen.map((b) => ({
      merchantName: b.merchantName,
      amountCents:  parseDollars(b.amountStr) ?? 0,
      dueDay:       b.dueDay,
    }));
    setSaving(true);
    setError(null);
    const ok = await postJson("/api/onboarding/fixed-bills", { bills: payload });
    setSaving(false);
    if (!ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setStep(2);
  }

  // ── Screen 3 actions ──
  async function saveDaytoday() {
    if (daytodayCents === null) return;
    setSaving(true);
    setError(null);
    const ok = await postJson("/api/onboarding/daytoday-budget", { daytodayBudgetCents: daytodayCents });
    setSaving(false);
    if (!ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setStep(3);
  }

  // ── Screen 4 actions ──
  function toggleFund(name: string) {
    setFunds((prev) => {
      const existing = prev.find((f) => f.name === name);
      if (existing) return prev.filter((f) => f.name !== name);
      return [...prev, { key: crypto.randomUUID(), name, monthlyStr: "", targetStr: "" }];
    });
  }

  function addCustomFund() {
    const name = customFund.trim();
    if (!name || funds.some((f) => f.name === name)) return;
    setFunds((prev) => [...prev, { key: crypto.randomUUID(), name, monthlyStr: "", targetStr: "" }]);
    setCustomFund("");
  }

  const fundsTotalCents = useMemo(
    () => funds.reduce((sum, f) => sum + (parseDollars(f.monthlyStr) ?? 0), 0),
    [funds],
  );

  async function saveFunds() {
    const payload = funds
      .map((f) => ({
        name:                     f.name,
        monthlyContributionCents: parseDollars(f.monthlyStr) ?? 0,
        annualTargetCents:        parseDollars(f.targetStr) ?? 0,
      }))
      .filter((f) => f.monthlyContributionCents > 0 || f.annualTargetCents > 0);
    setSaving(true);
    setError(null);
    const ok = await postJson("/api/onboarding/sinking-funds", { funds: payload });
    setSaving(false);
    if (!ok) { setError(GENERIC_ERRORS.unreachable); return; }
    // Force a fresh summary fetch on screen 5.
    setSummary(null);
    summaryRequested.current = false;
    setStep(4);
  }

  // ── Screen 5 actions ──
  async function saveIncome() {
    const cents = parseDollars(incomeStr);
    if (cents === null || cents <= 0) return;
    setSaving(true);
    setError(null);
    const ok = await postJson("/api/onboarding/summary", { monthlyIncomeCents: cents });
    setSaving(false);
    if (!ok) { setError(GENERIC_ERRORS.unreachable); return; }
    loadSummary();
  }

  async function finish() {
    setSaving(true);
    setError(null);
    const ok = await postJson("/api/onboarding/plan-ahead/complete", {});
    setSaving(false);
    if (!ok) { setError(GENERIC_ERRORS.unreachable); return; }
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
            Link your bank so we can find your recurring bills and spending patterns automatically.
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

      {/* ── Screen 2: confirm fixed bills ── */}
      {step === 1 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Confirm your fixed bills</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            These look like recurring charges. Keep the ones that are real monthly bills — uncheck anything that isn&apos;t.
          </p>

          {billsLoading && (
            <div className="space-y-2 mb-6" role="status" aria-label="Finding your bills">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
              ))}
            </div>
          )}

          {!billsLoading && bills !== null && bills.length === 0 && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
              No recurring charges found yet — add your first bill below.
            </p>
          )}

          {!billsLoading && bills !== null && bills.length > 0 && (
            <ul className="space-y-2 mb-6">
              {bills.map((b, idx) => (
                <li key={b.key} className="flex items-center gap-3 px-3 py-2 rounded-xl border border-stone-200 dark:border-white/5">
                  <input
                    id={`bill-${b.key}`}
                    type="checkbox"
                    checked={b.selected}
                    onChange={(e) =>
                      setBills((prev) => prev!.map((x, j) => (j === idx ? { ...x, selected: e.target.checked } : x)))
                    }
                    className="h-5 w-5 rounded accent-brand-green"
                  />
                  <label htmlFor={`bill-${b.key}`} className="flex-1 min-w-0">
                    <span className="block text-sm font-semibold text-brand-black dark:text-ink-50 truncate">{b.merchantName}</span>
                    <span className="block text-xs text-gray-500 dark:text-ink-50/65">
                      {b.dueDay ? `Around the ${b.dueDay}${ordinal(b.dueDay)}` : "Due date unknown"}
                      {b.confidence === "medium" && " · possible bill"}
                    </span>
                  </label>
                  <div className="w-28">
                    <label className="sr-only" htmlFor={`bill-amt-${b.key}`}>Amount for {b.merchantName}</label>
                    <input
                      id={`bill-amt-${b.key}`}
                      inputMode="decimal"
                      value={b.amountStr}
                      onChange={(e) =>
                        setBills((prev) => prev!.map((x, j) => (j === idx ? { ...x, amountStr: e.target.value } : x)))
                      }
                      className={`${inputCls} text-right`}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}

          {/* Add a bill */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6">
            <p className={labelCls}>Add a bill</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                aria-label="Bill name"
                placeholder="Name (e.g. Rent)"
                value={newBill.name}
                onChange={(e) => setNewBill((p) => ({ ...p, name: e.target.value }))}
                className={inputCls}
              />
              <input
                aria-label="Bill amount in dollars"
                placeholder="Amount"
                inputMode="decimal"
                value={newBill.amount}
                onChange={(e) => setNewBill((p) => ({ ...p, amount: e.target.value }))}
                className={`${inputCls} sm:w-32`}
              />
              <input
                aria-label="Day of month due"
                placeholder="Due day"
                inputMode="numeric"
                value={newBill.dueDay}
                onChange={(e) => setNewBill((p) => ({ ...p, dueDay: e.target.value }))}
                className={`${inputCls} sm:w-28`}
              />
              <button type="button" onClick={addManualBill} className={secondaryBtnCls}>Add</button>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-500 dark:text-ink-50/65">
              Fixed bills total:{" "}
              <strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(selectedTotalCents)}/mo</strong>
            </p>
            <button type="button" onClick={saveBills} disabled={saving || billsLoading} className={primaryBtnCls}>
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 3: day-to-day budget ── */}
      {step === 2 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Set your day-to-day budget</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Groceries, gas, eating out — everything that isn&apos;t a fixed bill.
          </p>

          {avgLoading && (
            <div className="h-32 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse mb-6" role="status" aria-label="Calculating your average" />
          )}

          {!avgLoading && average !== null && daytodayCents !== null && (
            <>
              <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-5 mb-6 text-center">
                <p className={labelCls}>Your 3-month average</p>
                <p className="text-3xl font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(average.averageCents)}<span className="text-base font-normal text-gray-500 dark:text-ink-50/65">/mo</span></p>
                {average.monthBreakdown.length > 0 && (
                  <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-2">
                    {average.monthBreakdown.map((m) => `${m.month}: ${fmtCentsRound(m.spentCents)}`).join(" · ")}
                  </p>
                )}
              </div>

              <label htmlFor="daytoday-slider" className={labelCls}>Monthly target</label>
              <input
                id="daytoday-slider"
                type="range"
                min={Math.round(average.averageCents * 0.5)}
                max={Math.max(Math.round(average.averageCents * 1.5), 100)}
                step={1000}
                value={daytodayCents}
                onChange={(e) => setDaytodayCents(Number(e.target.value))}
                className="w-full accent-brand-green mb-2 min-h-[44px]"
              />
              <p className="text-center text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
                {fmtCentsRound(daytodayCents)}/mo
              </p>
              <p className="text-center text-sm text-gray-500 dark:text-ink-50/65 mb-8">
                {daytodayCents < average.averageCents
                  ? `Setting a target ${fmtCentsRound(average.averageCents - daytodayCents)} below your average gives you room to save every month.`
                  : daytodayCents > average.averageCents
                    ? `That's ${fmtCentsRound(daytodayCents - average.averageCents)} above your recent average — extra breathing room.`
                    : "Matching your average keeps things steady while you settle in."}
              </p>

              <div className="flex justify-end">
                <button type="button" onClick={saveDaytoday} disabled={saving} className={primaryBtnCls}>
                  {saving ? "Saving…" : "Save & continue"}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Screen 4: sinking funds ── */}
      {step === 3 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Plan for the big stuff</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Sinking funds set aside a little each month for expenses you know are coming — so they never wreck a month.
          </p>

          <div className="flex flex-wrap gap-2 mb-6">
            {SUGGESTED_FUNDS.map((name) => {
              const active = funds.some((f) => f.name === name);
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => toggleFund(name)}
                  aria-pressed={active}
                  className={`px-3 py-2 rounded-full text-xs font-semibold border min-h-[36px] transition-colors ${
                    active
                      ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                      : "bg-white dark:bg-ink-800 border-stone-200 dark:border-white/8 text-gray-600 dark:text-ink-50/80 hover:border-brand-green"
                  }`}
                >
                  {name}
                </button>
              );
            })}
            <span className="inline-flex items-center gap-1">
              <input
                aria-label="Custom fund name"
                placeholder="Add your own"
                value={customFund}
                onChange={(e) => setCustomFund(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomFund(); } }}
                className={`${inputCls} !w-36 !py-1.5 !rounded-full text-xs`}
              />
              <button type="button" onClick={addCustomFund} className="text-xs font-semibold text-brand-green dark:text-emerald-400 px-2 min-h-[36px]">＋ Add</button>
            </span>
          </div>

          {funds.length > 0 && (
            <ul className="space-y-3 mb-6">
              {funds.map((f, idx) => (
                <li key={f.key} className="rounded-xl border border-stone-200 dark:border-white/5 p-4">
                  <div className="flex items-center justify-between mb-3">
                    <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{f.name}</p>
                    <button
                      type="button"
                      onClick={() => setFunds((prev) => prev.filter((x) => x.key !== f.key))}
                      className="text-xs text-gray-400 hover:text-rose-500 min-h-[32px]"
                      aria-label={`Remove ${f.name}`}
                    >
                      Remove
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor={`fund-monthly-${f.key}`} className={labelCls}>Monthly</label>
                      <input
                        id={`fund-monthly-${f.key}`}
                        inputMode="decimal"
                        placeholder="$0"
                        value={f.monthlyStr}
                        onChange={(e) =>
                          setFunds((prev) => prev.map((x, j) => (j === idx ? { ...x, monthlyStr: e.target.value } : x)))
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label htmlFor={`fund-target-${f.key}`} className={labelCls}>Annual target</label>
                      <input
                        id={`fund-target-${f.key}`}
                        inputMode="decimal"
                        placeholder="$0"
                        value={f.targetStr}
                        onChange={(e) =>
                          setFunds((prev) => prev.map((x, j) => (j === idx ? { ...x, targetStr: e.target.value } : x)))
                        }
                        className={inputCls}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-500 dark:text-ink-50/65">
              Monthly contributions:{" "}
              <strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(fundsTotalCents)}/mo</strong>
            </p>
            <button type="button" onClick={saveFunds} disabled={saving} className={primaryBtnCls}>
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
            {firstSetup ? "You're all set — your plan at a glance" : "Your plan at a glance"}
          </h1>
          {firstSetup && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-2">
              That&apos;s everything. Your dashboard is ready, and a quick checklist there will
              help you finish up.
            </p>
          )}

          {summaryLoading && (
            <div className="space-y-3 mt-6" role="status" aria-label="Loading your summary">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-14 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
              ))}
            </div>
          )}

          {!summaryLoading && summary && (
            <>
              {summary.monthlyIncomeCents === null && (
                <div className="rounded-xl bg-amber-50 dark:bg-ink-750 border border-amber-200 dark:border-white/8 p-4 my-4">
                  <p className="text-sm text-amber-900 dark:text-brand-gold-light mb-2">
                    Add your monthly take-home pay to see how your plan divides your income.
                  </p>
                  <div className="flex gap-2">
                    <input
                      aria-label="Monthly take-home pay in dollars"
                      placeholder="Monthly take-home"
                      inputMode="decimal"
                      value={incomeStr}
                      onChange={(e) => setIncomeStr(e.target.value)}
                      className={inputCls}
                    />
                    <button type="button" onClick={saveIncome} disabled={saving} className={secondaryBtnCls}>
                      {saving ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>
              )}

              <ul className="space-y-3 my-6">
                <SummaryRow color="bg-teal-500"  label="Fixed bills"         cents={summary.fixedTotalCents}     pct={summary.fixedPct} />
                <SummaryRow color="bg-amber-400" label="Day-to-day spending" cents={summary.daytodayBudgetCents} pct={summary.daytodayPct} />
                <SummaryRow color="bg-rose-400"  label="Sinking funds"       cents={summary.sinkingTotalCents}   pct={summary.sinkingPct} />
                {summary.remainderCents !== null && (
                  <SummaryRow
                    color={summary.remainderCents >= 0 ? "bg-emerald-500" : "bg-rose-600"}
                    label={summary.remainderCents >= 0 ? "Left over" : "Over-allocated"}
                    cents={Math.abs(summary.remainderCents)}
                    pct={summary.remainderPct}
                  />
                )}
              </ul>

              {summary.monthlyIncomeCents !== null && (
                <div className="flex h-3 rounded-full overflow-hidden mb-8" aria-hidden>
                  <div className="bg-teal-500"  style={{ width: `${clampPct(summary.fixedPct)}%` }} />
                  <div className="bg-amber-400" style={{ width: `${clampPct(summary.daytodayPct)}%` }} />
                  <div className="bg-rose-400"  style={{ width: `${clampPct(summary.sinkingPct)}%` }} />
                  <div className="bg-stone-200 dark:bg-ink-700 flex-1" />
                </div>
              )}

              {summary.coachConnected && (
                <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
                  Your coach will be notified that your plan is ready to review.
                </p>
              )}

              <div className="flex justify-end">
                <button type="button" onClick={finish} disabled={saving} className={primaryBtnCls}>
                  {saving ? "Finishing…" : "Finish setup"}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function clampPct(pct: number | null): number {
  return Math.max(0, Math.min(100, pct ?? 0));
}

function ordinal(day: number): string {
  if (day % 100 >= 11 && day % 100 <= 13) return "th";
  switch (day % 10) {
    case 1: return "st";
    case 2: return "nd";
    case 3: return "rd";
    default: return "th";
  }
}

function SummaryRow({ color, label, cents, pct }: { color: string; label: string; cents: number; pct: number | null }) {
  return (
    <li className="flex items-center gap-3 rounded-xl border border-stone-200 dark:border-white/5 px-4 py-3">
      <span className={`h-3 w-3 rounded-full ${color}`} aria-hidden />
      <span className="flex-1 text-sm font-semibold text-brand-black dark:text-ink-50">{label}</span>
      {pct !== null && <span className="text-xs text-gray-500 dark:text-ink-50/65">{pct}%</span>}
      <span className="text-sm font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(cents)}</span>
    </li>
  );
}

"use client";

/**
 * Plan-ahead (three buckets) framing band for /app/budget — the method has
 * no dashboard component (the classic envelope page IS its day-to-day view),
 * so the budget page frames the envelopes with the plan the user set up:
 * fixed bills / day-to-day / sinking funds vs monthly income.
 *
 * The teal/amber/rose palette is this method's own (CLAUDE.md rule — matches
 * the onboarding summary) and never leaks to other methods' surfaces.
 *
 * With `canEdit` (the /app/budget render, owner only — the home dashboard
 * and partner view stay read-only and keep the "Adjust plan" link) each
 * bucket row carries an inline Edit affordance: day-to-day is a single
 * target input (with the 3-month average as a reference point), and bills /
 * sinking funds expand per-line editors (rename / amount / due day, remove,
 * add) that save through the onboarding clean-replace endpoints. Removing a
 * fund with money saved asks first. Totals are server props from the setup
 * row, so saves router.refresh() to reconcile. This replaced the separate
 * budget-targets editor section (2026-06-12); the endpoints are unchanged.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import type { PlanAheadMethodData } from "@/lib/budget-methods/types";
import type { DaytodayAverageResponse } from "@/schemas/api/responses";
import { parseDollarsToCents, centsToDollarInput } from "@/components/budget/targets/currency";
import { notifyTargetsSaved } from "@/components/budget/targets/targets-refresh";

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

const saveButtonClass =
  "px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]";

const ghostButtonClass =
  "px-3 py-2 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[40px]";

const addLinkClass =
  "px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[36px]";

const fieldLabelClass =
  "block text-[11px] font-semibold text-gray-400 dark:text-ink-50/45 mb-1";

interface BillDraft {
  id: string;
  merchantName: string;
  amountInput: string;
  dueDayInput: string;
}

interface FundDraft {
  id: string;
  name: string;
  contributionInput: string;
  targetInput: string;
  savedToDateCents: number;
}

type EditPanel = "fixed" | "daytoday" | "sinking" | null;

export default function PlanAheadBucketBand({
  data,
  monthlyIncomeCents,
  canEdit = false,
  initialBills,
  initialFunds,
}: {
  data: PlanAheadMethodData;
  monthlyIncomeCents: number | null;
  canEdit?: boolean;
  /** Edit-state props (canEdit renders only) — from the server render. */
  initialBills?: { id: string; merchantName: string; amountCents: number; dueDay: number | null }[];
  initialFunds?: {
    id: string;
    name: string;
    monthlyContributionCents: number;
    annualTargetCents: number;
    savedToDateCents: number;
  }[];
}) {
  const router = useRouter();
  const [openPanel, setOpenPanel] = useState<EditPanel>(null);

  // ── Day-to-day ─────────────────────────────────────────────────────────────
  const [daytodayInput, setDaytodayInput] = useState(centsToDollarInput(data.daytoday_budget_cents));
  const [averageCents, setAverageCents] = useState<number | null>(null);
  const [savingDaytoday, setSavingDaytoday] = useState(false);

  useEffect(() => {
    if (openPanel !== "daytoday" || averageCents !== null) return;
    let cancelled = false;
    void fetch("/api/onboarding/daytoday-average")
      .then((res) => (res.ok ? (res.json() as Promise<DaytodayAverageResponse>) : null))
      .then((d) => {
        if (!cancelled && d) setAverageCents(d.averageCents);
      })
      .catch(() => { /* reference point only — fine without it */ });
    return () => { cancelled = true; };
  }, [openPanel, averageCents]);

  async function saveDaytoday() {
    const cents = parseDollarsToCents(daytodayInput);
    if (cents === null) {
      toast.error("Enter a valid dollar amount");
      return;
    }
    setSavingDaytoday(true);
    try {
      const res = await fetch("/api/settings/budget/three-buckets/daytoday", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ daytodayBudgetCents: cents }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your day-to-day target. Please try again.");
        return;
      }
      toast.success("Day-to-day target updated");
      setOpenPanel(null);
      notifyTargetsSaved();
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingDaytoday(false);
    }
  }

  // ── Fixed bills ────────────────────────────────────────────────────────────
  const [bills, setBills] = useState<BillDraft[]>(
    (initialBills ?? []).map((b) => ({
      id:           b.id,
      merchantName: b.merchantName,
      amountInput:  centsToDollarInput(b.amountCents),
      dueDayInput:  b.dueDay !== null ? String(b.dueDay) : "",
    })),
  );
  const [savingBills, setSavingBills] = useState(false);

  const billsTotalCents = bills.reduce((sum, b) => sum + (parseDollarsToCents(b.amountInput) ?? 0), 0);

  function updateBill(id: string, patch: Partial<BillDraft>) {
    setBills((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function saveBills() {
    const payload: { merchantName: string; amountCents: number; dueDay: number | null }[] = [];
    for (const b of bills) {
      const amountCents = parseDollarsToCents(b.amountInput);
      const dueDay = b.dueDayInput === "" ? null : Number(b.dueDayInput);
      if (!b.merchantName.trim() || amountCents === null) {
        toast.error("Every bill needs a name and a valid amount");
        return;
      }
      if (dueDay !== null && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) {
        toast.error("Due day must be between 1 and 31");
        return;
      }
      payload.push({ merchantName: b.merchantName.trim(), amountCents, dueDay });
    }
    setSavingBills(true);
    try {
      const res = await fetch("/api/onboarding/fixed-bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bills: payload }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your fixed bills. Please try again.");
        return;
      }
      toast.success("Fixed bills updated");
      setOpenPanel(null);
      notifyTargetsSaved();
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingBills(false);
    }
  }

  // ── Sinking funds ──────────────────────────────────────────────────────────
  const [funds, setFunds] = useState<FundDraft[]>(
    (initialFunds ?? []).map((f) => ({
      id:                f.id,
      name:              f.name,
      contributionInput: centsToDollarInput(f.monthlyContributionCents),
      targetInput:       centsToDollarInput(f.annualTargetCents),
      savedToDateCents:  f.savedToDateCents,
    })),
  );
  const [confirmRemoveFundId, setConfirmRemoveFundId] = useState<string | null>(null);
  const [savingFunds, setSavingFunds] = useState(false);

  const fundsTotalCents = funds.reduce((sum, f) => sum + (parseDollarsToCents(f.contributionInput) ?? 0), 0);

  function updateFund(id: string, patch: Partial<FundDraft>) {
    setFunds((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function requestRemoveFund(fund: FundDraft) {
    if (fund.savedToDateCents > 0) {
      setConfirmRemoveFundId(fund.id);
    } else {
      setFunds((rows) => rows.filter((r) => r.id !== fund.id));
    }
  }

  async function saveFunds() {
    const payload: { name: string; monthlyContributionCents: number; annualTargetCents: number }[] = [];
    for (const f of funds) {
      const contribution = parseDollarsToCents(f.contributionInput);
      const target = parseDollarsToCents(f.targetInput);
      if (!f.name.trim() || contribution === null || target === null) {
        toast.error("Every fund needs a name, a monthly contribution, and an annual target");
        return;
      }
      payload.push({ name: f.name.trim(), monthlyContributionCents: contribution, annualTargetCents: target });
    }
    setSavingFunds(true);
    try {
      const res = await fetch("/api/onboarding/sinking-funds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ funds: payload }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your sinking funds. Please try again.");
        return;
      }
      toast.success("Sinking funds updated");
      setOpenPanel(null);
      notifyTargetsSaved();
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingFunds(false);
    }
  }

  // ── Band layout ────────────────────────────────────────────────────────────
  const income = monthlyIncomeCents ?? 0;
  const planned = data.fixed_total_cents + data.daytoday_budget_cents + data.sinking_total_cents;
  if (planned <= 0 && !canEdit) return null;
  const base = income > 0 ? income : Math.max(planned, 1);
  const fixedPct    = (data.fixed_total_cents / base) * 100;
  const daytodayPct = (data.daytoday_budget_cents / base) * 100;
  const sinkingPct  = (data.sinking_total_cents / base) * 100;
  const remainderCents = income > 0 ? income - planned : null;

  const rows: { key: Exclude<EditPanel, null>; label: string; cents: number; dot: string }[] = [
    { key: "fixed",    label: "Fixed Bills",         cents: data.fixed_total_cents,     dot: "bg-teal-500" },
    { key: "daytoday", label: "Day-to-Day Spending", cents: data.daytoday_budget_cents, dot: "bg-amber-400" },
    { key: "sinking",  label: "Sinking Funds",       cents: data.sinking_total_cents,   dot: "bg-rose-400" },
  ];

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Your three buckets</h2>
        {!canEdit && (
          <Link
            href="/app/onboarding/three-buckets"
            className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px] inline-flex items-center"
          >
            Adjust plan
          </Link>
        )}
      </div>

      <div className="h-3 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden flex mb-4" role="img"
           aria-label={`Plan: ${fmtCentsRound(data.fixed_total_cents)} fixed, ${fmtCentsRound(data.daytoday_budget_cents)} day-to-day, ${fmtCentsRound(data.sinking_total_cents)} sinking funds`}>
        <div className="bg-teal-500"  style={{ width: `${clampPct(fixedPct)}%` }} />
        <div className="bg-amber-400" style={{ width: `${clampPct(daytodayPct)}%` }} />
        <div className="bg-rose-400"  style={{ width: `${clampPct(sinkingPct)}%` }} />
      </div>

      <ul className={canEdit ? "space-y-2" : "grid grid-cols-1 sm:grid-cols-3 gap-3"}>
        {rows.map((r) => (
          <li key={r.key}>
            <div className="flex items-center gap-2 text-sm">
              <span aria-hidden className={`h-2.5 w-2.5 rounded-full shrink-0 ${r.dot}`} />
              <span className="text-gray-500 dark:text-ink-50/65 flex-1 min-w-0 truncate">{r.label}</span>
              <strong className="text-brand-black dark:text-ink-50 tabular-nums">{fmtCentsRound(r.cents)}</strong>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setOpenPanel((p) => (p === r.key ? null : r.key))}
                  aria-expanded={openPanel === r.key}
                  aria-label={`Edit ${r.label}`}
                  className="px-2 py-1 rounded-lg text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-brand-green dark:hover:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[28px]"
                >
                  {openPanel === r.key ? "Close" : "Edit"}
                </button>
              )}
            </div>

            {/* ── Inline editors ── */}
            {canEdit && openPanel === r.key && r.key === "daytoday" && (
              <div className="mt-2 mb-1 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
                {averageCents !== null && (
                  <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
                    Your 3-month average is {fmtCentsRound(averageCents)}.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={daytodayInput}
                      onChange={(e) => setDaytodayInput(e.target.value)}
                      aria-label="Day-to-day monthly budget in dollars"
                      className={`${inputClass} w-36 pl-7`}
                    />
                  </div>
                  <button type="button" onClick={() => void saveDaytoday()} disabled={savingDaytoday} className={saveButtonClass}>
                    {savingDaytoday ? "Saving…" : "Save"}
                  </button>
                  <button type="button" onClick={() => setOpenPanel(null)} className={ghostButtonClass}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {canEdit && openPanel === r.key && r.key === "fixed" && (
              <div className="mt-2 mb-1 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
                <ul className="space-y-2">
                  {bills.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={b.merchantName}
                        onChange={(e) => updateBill(b.id, { merchantName: e.target.value })}
                        placeholder="Bill name"
                        aria-label="Bill name"
                        className={`${inputClass} flex-1 min-w-[10rem]`}
                      />
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={b.amountInput}
                          onChange={(e) => updateBill(b.id, { amountInput: e.target.value })}
                          aria-label="Bill amount in dollars"
                          className={`${inputClass} w-28 pl-7`}
                        />
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={b.dueDayInput}
                        onChange={(e) => updateBill(b.id, { dueDayInput: e.target.value })}
                        placeholder="Day"
                        aria-label="Due day of month"
                        className={`${inputClass} w-16`}
                      />
                      <button
                        type="button"
                        onClick={() => setBills((rows2) => rows2.filter((x) => x.id !== b.id))}
                        aria-label={`Remove ${b.merchantName || "bill"}`}
                        className="w-10 h-10 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() =>
                    setBills((rows2) => [
                      ...rows2,
                      { id: crypto.randomUUID(), merchantName: "", amountInput: "", dueDayInput: "" },
                    ])
                  }
                  className={`mt-3 ${addLinkClass}`}
                >
                  + Add a bill
                </button>
                <div className="mt-4 pt-4 border-t border-stone-200/70 dark:border-white/8 flex items-center justify-between">
                  <p className="text-sm text-gray-500 dark:text-ink-50/65">
                    Total: <span className="font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(billsTotalCents)}/month</span>
                  </p>
                  <button type="button" onClick={() => void saveBills()} disabled={savingBills} className={saveButtonClass}>
                    {savingBills ? "Saving…" : "Save bills"}
                  </button>
                </div>
              </div>
            )}

            {canEdit && openPanel === r.key && r.key === "sinking" && (
              <div className="mt-2 mb-1 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
                <ul className="space-y-3">
                  {funds.map((f) => (
                    <li key={f.id}>
                      <div className="flex flex-wrap items-end gap-2">
                        <div className="flex-1 min-w-[10rem]">
                          <label htmlFor={`band-fund-name-${f.id}`} className={fieldLabelClass}>Fund name</label>
                          <input
                            id={`band-fund-name-${f.id}`}
                            type="text"
                            value={f.name}
                            onChange={(e) => updateFund(f.id, { name: e.target.value })}
                            placeholder="Fund name"
                            className={`${inputClass} w-full`}
                          />
                        </div>
                        <div>
                          <label htmlFor={`band-fund-monthly-${f.id}`} className={fieldLabelClass}>Monthly</label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                            <input
                              id={`band-fund-monthly-${f.id}`}
                              type="text"
                              inputMode="decimal"
                              value={f.contributionInput}
                              onChange={(e) => updateFund(f.id, { contributionInput: e.target.value })}
                              className={`${inputClass} w-28 pl-7`}
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor={`band-fund-target-${f.id}`} className={fieldLabelClass}>Annual target</label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                            <input
                              id={`band-fund-target-${f.id}`}
                              type="text"
                              inputMode="decimal"
                              value={f.targetInput}
                              onChange={(e) => updateFund(f.id, { targetInput: e.target.value })}
                              className={`${inputClass} w-28 pl-7`}
                            />
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => requestRemoveFund(f)}
                          aria-label={`Remove ${f.name || "fund"}`}
                          className="w-10 h-10 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                        >
                          ✕
                        </button>
                      </div>
                      {confirmRemoveFundId === f.id && (
                        <div className="mt-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-4 py-3">
                          <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed">
                            Remove {f.name}? Your saved amount will be cleared.
                          </p>
                          <div className="mt-2 flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setFunds((rows2) => rows2.filter((x) => x.id !== f.id));
                                setConfirmRemoveFundId(null);
                              }}
                              className="px-3 py-1.5 rounded-xl text-sm font-semibold bg-red-600 text-white hover:opacity-90 transition-opacity min-h-[36px]"
                            >
                              Remove fund
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveFundId(null)}
                              className="px-3 py-1.5 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[36px]"
                            >
                              Keep it
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() =>
                    setFunds((rows2) => [
                      ...rows2,
                      { id: crypto.randomUUID(), name: "", contributionInput: "", targetInput: "", savedToDateCents: 0 },
                    ])
                  }
                  className={`mt-3 ${addLinkClass}`}
                >
                  + Add a fund
                </button>
                <div className="mt-4 pt-4 border-t border-stone-200/70 dark:border-white/8 flex items-center justify-between">
                  <p className="text-sm text-gray-500 dark:text-ink-50/65">
                    Total: <span className="font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(fundsTotalCents)}/month</span>
                  </p>
                  <button type="button" onClick={() => void saveFunds()} disabled={savingFunds} className={saveButtonClass}>
                    {savingFunds ? "Saving…" : "Save funds"}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      {remainderCents !== null && (
        <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
          {remainderCents >= 0
            ? <>Planned {fmtCentsRound(planned)} of {fmtCentsRound(income)} expected income — {fmtCentsRound(remainderCents)} unassigned.</>
            : <>Planned {fmtCentsRound(planned)} against {fmtCentsRound(income)} expected income — {fmtCentsRound(Math.abs(remainderCents))} over.</>}
        </p>
      )}
    </section>
  );
}

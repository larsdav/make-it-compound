"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import type { DaytodayAverageResponse } from "@/schemas/api/responses";
import { parseDollarsToCents, centsToDollarInput } from "./currency";
import { notifyTargetsSaved } from "./targets-refresh";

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

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between text-left px-6 py-4 min-h-[44px]"
      >
        <div>
          <p className="text-sm font-bold text-brand-black dark:text-ink-50">{title}</p>
          {subtitle && <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{subtitle}</p>}
        </div>
        <span aria-hidden className="text-gray-400 text-sm">{open ? "▴" : "▾"}</span>
      </button>
      {open && <div className="px-6 pb-6">{children}</div>}
    </div>
  );
}

const inputClass =
  "w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

const saveButtonClass =
  "px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]";

/**
 * Plan Ahead target editor (Gap 13): day-to-day budget, fixed bills, and
 * sinking funds in three collapsible sections. Bills and funds save through
 * the existing onboarding clean-replace endpoints; the day-to-day target has
 * its own settings endpoint.
 */
export default function PlanAheadTargetsEditor({
  initialDaytodayCents,
  initialBills,
  initialFunds,
}: {
  initialDaytodayCents: number;
  initialBills: { id: string; merchantName: string; amountCents: number; dueDay: number | null }[];
  initialFunds: {
    id: string;
    name: string;
    monthlyContributionCents: number;
    annualTargetCents: number;
    savedToDateCents: number;
  }[];
}) {
  // The plan-ahead bucket band on /app/budget is server-rendered from the
  // setup row — refresh the route after a save so it reconciles.
  const router = useRouter();

  // ── Day-to-day ─────────────────────────────────────────────────────────────
  const [daytodayInput, setDaytodayInput] = useState(centsToDollarInput(initialDaytodayCents));
  const [savedDaytodayCents, setSavedDaytodayCents] = useState(initialDaytodayCents);
  const [averageCents, setAverageCents] = useState<number | null>(null);
  const [savingDaytoday, setSavingDaytoday] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/onboarding/daytoday-average")
      .then((res) => (res.ok ? (res.json() as Promise<DaytodayAverageResponse>) : null))
      .then((data) => {
        if (!cancelled && data) setAverageCents(data.averageCents);
      })
      .catch(() => { /* reference point only — fine without it */ });
    return () => { cancelled = true; };
  }, []);

  async function saveDaytoday() {
    const cents = parseDollarsToCents(daytodayInput);
    if (cents === null) {
      toast.error("Enter a valid dollar amount");
      return;
    }
    setSavingDaytoday(true);
    try {
      const res = await fetch("/api/settings/budget/plan-ahead/daytoday", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ daytodayBudgetCents: cents }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your day-to-day target. Please try again.");
        return;
      }
      setSavedDaytodayCents(cents);
      toast.success("Day-to-day target updated");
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
    initialBills.map((b) => ({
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
    initialFunds.map((f) => ({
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
      notifyTargetsSaved();
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingFunds(false);
    }
  }

  return (
    <>
      <Section title="Day-to-day budget" subtitle={`Current target: ${fmtCentsRound(savedDaytodayCents)}/month`}>
        {averageCents !== null && (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
            Your 3-month average is {fmtCentsRound(averageCents)}. Your current target is{" "}
            {fmtCentsRound(savedDaytodayCents)}.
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
        </div>
      </Section>

      <Section title="Fixed bills" subtitle={`${bills.length} bills · ${fmtCentsRound(billsTotalCents)}/month`}>
        <ul className="space-y-2">
          {bills.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={b.merchantName}
                onChange={(e) => updateBill(b.id, { merchantName: e.target.value })}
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
                onClick={() => setBills((rows) => rows.filter((r) => r.id !== b.id))}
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
            setBills((rows) => [
              ...rows,
              { id: crypto.randomUUID(), merchantName: "", amountInput: "", dueDayInput: "" },
            ])
          }
          className="mt-3 px-3 py-2 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px]"
        >
          + Add a bill
        </button>
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8 flex items-center justify-between">
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Total: <span className="font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(billsTotalCents)}/month</span>
          </p>
          <button type="button" onClick={() => void saveBills()} disabled={savingBills} className={saveButtonClass}>
            {savingBills ? "Saving…" : "Save bills"}
          </button>
        </div>
      </Section>

      <Section title="Sinking funds" subtitle={`${funds.length} funds · ${fmtCentsRound(fundsTotalCents)}/month`}>
        <ul className="space-y-3">
          {funds.map((f) => (
            <li key={f.id}>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={f.name}
                  onChange={(e) => updateFund(f.id, { name: e.target.value })}
                  aria-label="Fund name"
                  className={`${inputClass} flex-1 min-w-[10rem]`}
                />
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={f.contributionInput}
                    onChange={(e) => updateFund(f.id, { contributionInput: e.target.value })}
                    aria-label="Monthly contribution in dollars"
                    className={`${inputClass} w-28 pl-7`}
                  />
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={f.targetInput}
                    onChange={(e) => updateFund(f.id, { targetInput: e.target.value })}
                    aria-label="Annual target in dollars"
                    className={`${inputClass} w-28 pl-7`}
                  />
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
                        setFunds((rows) => rows.filter((r) => r.id !== f.id));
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
            setFunds((rows) => [
              ...rows,
              { id: crypto.randomUUID(), name: "", contributionInput: "", targetInput: "", savedToDateCents: 0 },
            ])
          }
          className="mt-3 px-3 py-2 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px]"
        >
          + Add a fund
        </button>
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8 flex items-center justify-between">
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Total: <span className="font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(fundsTotalCents)}/month</span>
          </p>
          <button type="button" onClick={() => void saveFunds()} disabled={savingFunds} className={saveButtonClass}>
            {savingFunds ? "Saving…" : "Save funds"}
          </button>
        </div>
      </Section>
    </>
  );
}

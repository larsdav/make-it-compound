"use client";

/**
 * Pay-period overlay card (Spec 3, Tier A).
 *
 * Sits on the budget page above the envelopes. When the user has set a pay
 * schedule it answers "what does THIS paycheck cover?" — the current pay period
 * range, expected take-home for the period, the next payday, and days left.
 * When no schedule is set it offers a compact setup prompt.
 *
 * The period math is the pure `lib/budget/pay-periods` engine (safe in the
 * client bundle — no server deps). Writes go through the Server Actions, which
 * are mirrored by `/api/pay-schedule` for mobile.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { savePaySchedule, deletePaySchedule } from "@/app/(app)/actions";
import {
  currentPayPeriod,
  nextPayDateIso,
  expectedPeriodIncomeCents,
  daysLeftInPeriod,
  type PaySchedule,
  type PayFrequency,
} from "@/lib/budget/pay-periods";
import { fmtCents as fmt } from "@/lib/format";
import { toastActionError } from "@/lib/errors/stale-deployment";

function fmtDate(iso: string): string {
  // Midday avoids any TZ rollover when formatting a date-only string.
  return new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const FREQ_OPTIONS: Array<{ value: PayFrequency; label: string }> = [
  { value: "weekly",      label: "Weekly" },
  { value: "biweekly",    label: "Every 2 Weeks" },
  { value: "semimonthly", label: "Twice a Month" },
  { value: "monthly",     label: "Monthly" },
];

interface Props {
  initialSchedule: PaySchedule | null;
  /** The month's expected income (cents) — fallback when no per-check amount. */
  monthlyExpectedCents: number;
  /** Server's "today" (YYYY-MM-DD), so client + server period math agree. */
  todayIso: string;
}

export default function PayPeriodCard({ initialSchedule, monthlyExpectedCents, todayIso }: Props) {
  const router = useRouter();
  const [schedule, setSchedule] = useState<PaySchedule | null>(initialSchedule);
  const [editing, setEditing] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Form state
  const [frequency, setFrequency] = useState<PayFrequency>(initialSchedule?.frequency ?? "biweekly");
  const [anchorDate, setAnchorDate] = useState<string>(initialSchedule?.anchorDate ?? todayIso);
  const [amountStr, setAmountStr] = useState<string>(
    initialSchedule?.amountCents != null ? (initialSchedule.amountCents / 100).toFixed(2) : "",
  );

  function save() {
    const amountCents = amountStr.trim() ? Math.round(parseFloat(amountStr) * 100) : null;
    if (amountStr.trim() && (amountCents === null || Number.isNaN(amountCents) || amountCents < 0)) {
      toast.error("Enter a valid amount");
      return;
    }
    startTransition(async () => {
      try {
        const res = await savePaySchedule({ frequency, anchorDate, amountCents });
        if (res?.error) { toast.error(res.error); return; }
        setSchedule({ frequency, anchorDate, amountCents });
        setEditing(false);
        toast.success("Paycheck Cadence saved");
        router.refresh();
      } catch (err) {
        toastActionError(err, "Couldn't reach the server. Please try again.");
      }
    });
  }

  function remove() {
    startTransition(async () => {
      try {
        const res = await deletePaySchedule();
        if (res?.error) { toast.error(res.error); return; }
        setSchedule(null);
        setEditing(false);
        toast.success("Paycheck Cadence removed");
        router.refresh();
      } catch (err) {
        toastActionError(err, "Couldn't reach the server. Please try again.");
      }
    });
  }

  // ── Setup prompt (no schedule, not editing) ──
  if (!schedule && !editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="w-full text-left rounded-2xl border border-dashed border-stone-300 dark:border-white/5 px-5 py-3.5 text-sm text-gray-500 dark:text-ink-50/65 hover:border-brand-green hover:text-brand-black dark:hover:text-ink-50 transition-colors"
      >
        💸 <span className="font-medium">Budget by paycheck?</span> Tell us how often you&apos;re paid to
        see what each check needs to cover.
      </button>
    );
  }

  // ── Editor ──
  if (editing) {
    return (
      <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 shadow-sm dark:shadow-none px-5 py-4 space-y-3">
        <p className="text-xs font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65">Paycheck Cadence</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mb-1">How often</span>
            <select
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as PayFrequency)}
              className="w-full rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm px-2 py-1.5 text-brand-black dark:text-ink-50 focus:ring-2 focus:ring-brand-green focus:outline-none"
            >
              {FREQ_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mb-1">A recent payday</span>
            <input
              type="date"
              value={anchorDate}
              onChange={(e) => setAnchorDate(e.target.value)}
              className="w-full rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm px-2 py-1.5 text-brand-black dark:text-ink-50 focus:ring-2 focus:ring-brand-green focus:outline-none"
            />
          </label>
          <label className="block">
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mb-1">Per check (optional)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="2,000"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              className="w-full rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm px-2 py-1.5 text-brand-black dark:text-ink-50 focus:ring-2 focus:ring-brand-green focus:outline-none"
            />
          </label>
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          {schedule ? (
            <button type="button" onClick={remove} disabled={isPending} className="text-xs text-rose-500 hover:underline disabled:opacity-50">Remove</button>
          ) : <span />}
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setEditing(false)} disabled={isPending} className="text-xs px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:bg-stone-50 dark:hover:bg-ink-750 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={save} disabled={isPending} className="text-xs px-3 py-1.5 rounded-lg bg-brand-green dark:bg-pine-deep text-white font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen disabled:opacity-50">Save</button>
          </div>
        </div>
      </div>
    );
  }

  // ── Summary (schedule set) ──
  const period = currentPayPeriod(schedule!, todayIso);
  const nextPay = nextPayDateIso(schedule!, todayIso);
  const perCheck = expectedPeriodIncomeCents(schedule!, monthlyExpectedCents);
  const daysLeft = daysLeftInPeriod(schedule!, todayIso);

  return (
    <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 shadow-sm dark:shadow-none px-5 py-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-gray-500 dark:text-ink-50/65">This paycheck</p>
          <p className="text-base font-bold text-brand-black dark:text-ink-50">
            {fmtDate(period.startIso)} – {fmtDate(period.endIso)}
          </p>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-ink-50/65">
            <span className="font-semibold text-brand-green dark:text-emerald-400">{fmt(perCheck)}</span> expected
            {schedule!.amountCents == null && " (est.)"} · next payday {fmtDate(nextPay)} ·{" "}
            {daysLeft} {daysLeft === 1 ? "day" : "days"} left
          </p>
        </div>
        <button type="button" onClick={() => setEditing(true)} className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50 hover:underline shrink-0">Edit</button>
      </div>
    </div>
  );
}

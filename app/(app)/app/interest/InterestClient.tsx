"use client";

import { useState, useTransition, useMemo } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { amortize } from "@/lib/interest/payoff";

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  }).format(cents / 100);
}

// ─── Inline 1098 entry ────────────────────────────────────────────────────
// Lets the user write the official 1098 / 1098-E numbers without leaving the
// interest page. Hits the same /api/tax-inputs endpoint /app/taxes uses.

interface Inline1098FormProps {
  taxYear:           number;
  mortgageEstCents:  number;
  studentEstCents:   number;
  mortgage1098Cents: number | null;
  student1098Cents:  number | null;
}

export function Inline1098Form(p: Inline1098FormProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const dollars = (c: number | null) => (c == null ? "" : (c / 100).toFixed(2));
  const [mort, setMort]     = useState(dollars(p.mortgage1098Cents));
  const [stud, setStud]     = useState(dollars(p.student1098Cents));

  function save() {
    startTransition(async () => {
      try {
        const res = await fetch("/api/tax-inputs", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            taxYear: p.taxYear,
            mortgageInterest1098Cents:     mort || null,
            studentLoanInterest1098ECents: stud || null,
          }),
        });
        if (!res.ok) { toast.error("Could not save 1098 amounts"); return; }
        toast.success("Saved");
        setOpen(false);
        router.refresh();
      } catch {
        toast.error("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="mt-3">
      {!open ? (
        <button
          onClick={() => setOpen(true)}
          className="text-xs font-semibold text-brand-green hover:underline"
        >
          {p.mortgage1098Cents || p.student1098Cents ? "Edit 1098 amounts here" : "Enter 1098 amounts here"}
        </button>
      ) : (
        <div className="bg-white dark:bg-ink-800 rounded-xl p-3 mt-2 space-y-2 border border-stone-200 dark:border-white/8">
          {p.mortgageEstCents > 0 && (
            <label className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 text-xs">
              <span className="sm:w-32 text-gray-600 dark:text-ink-50/65">1098 Box 1 (mortgage)</span>
              <div className="flex items-center gap-1 flex-1 min-w-0">
                <span className="text-gray-400">$</span>
                <input
                  type="text" inputMode="decimal" value={mort} maxLength={12}
                  aria-label="1098 Box 1 mortgage interest"
                  onChange={(e) => setMort(e.target.value)}
                  placeholder={(p.mortgageEstCents / 100).toFixed(2)}
                  className="flex-1 min-w-0 px-2 py-1 rounded border border-stone-300 dark:border-white/5 bg-white dark:bg-ink-900 text-sm"
                />
              </div>
            </label>
          )}
          {p.studentEstCents > 0 && (
            <label className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 text-xs">
              <span className="sm:w-32 text-gray-600 dark:text-ink-50/65">1098-E (student)</span>
              <div className="flex items-center gap-1 flex-1 min-w-0">
                <span className="text-gray-400">$</span>
                <input
                  type="text" inputMode="decimal" value={stud} maxLength={12}
                  aria-label="1098-E student loan interest"
                  onChange={(e) => setStud(e.target.value)}
                  placeholder={(p.studentEstCents / 100).toFixed(2)}
                  className="flex-1 min-w-0 px-2 py-1 rounded border border-stone-300 dark:border-white/5 bg-white dark:bg-ink-900 text-sm"
                />
              </div>
            </label>
          )}
          <div className="flex gap-2 pt-1">
            <button
              onClick={save} disabled={pending}
              className="text-xs font-bold bg-brand-green dark:bg-pine-deep text-white px-3 py-1.5 rounded-lg hover:bg-brand-green/90 disabled:opacity-60"
            >{pending ? "Saving…" : "Save"}</button>
            <button
              onClick={() => setOpen(false)}
              className="text-xs font-semibold text-gray-500 px-3 py-1.5 rounded-lg hover:bg-stone-100 dark:hover:bg-ink-750"
            >Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Manual APR per account ───────────────────────────────────────────────
// Upserts a debts row for the given accountId. If a debt row already
// exists we PATCH it; otherwise we POST a new minimal one that the
// rest of the app (goals, payoff calculator) can read.

interface ManualAprFormProps {
  accountId:       string;
  accountName:     string;
  balanceCents:    number;
  debtId:          string | null;
  debtType:        string; // "credit_card" | "student_loan" | ...
}

export function ManualAprForm(p: ManualAprFormProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [apr, setApr] = useState("");

  function save() {
    // Strip just the common noise ("%", commas, whitespace) — but keep
    // sign + digits + dot so Number() can still flag negatives and other
    // malformed input via the bounds check below. Server still validates
    // authoritatively via Zod max(10000) bps.
    const clean = apr.replace(/[%,\s]/g, "");
    const n = Number(clean);
    if (!clean || !Number.isFinite(n) || n < 0 || n > 100) {
      toast.error("APR must be between 0 and 100"); return;
    }
    const aprBps = Math.round(n * 100);
    startTransition(async () => {
      try {
        const res = p.debtId
          ? await fetch(`/api/debts/${p.debtId}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ aprBasisPoints: aprBps }),
            })
          : await fetch("/api/debts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name:                 p.accountName,
                type:                 p.debtType,
                balanceCents:         Math.abs(p.balanceCents),
                originalBalanceCents: Math.abs(p.balanceCents),
                aprBasisPoints:       aprBps,
                minPaymentCents:      0,
                payoffStrategy:       "avalanche",
                accountId:            p.accountId,
              }),
            });
        if (!res.ok) { toast.error("Could not save APR"); return; }
        toast.success("APR saved");
        setOpen(false);
        router.refresh();
      } catch {
        toast.error("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="text-[10px] font-semibold text-brand-green hover:underline whitespace-nowrap"
      >Set APR</button>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="text" inputMode="decimal" value={apr} autoFocus maxLength={6}
        aria-label={`APR for ${p.accountName}`}
        onChange={(e) => setApr(e.target.value)} placeholder="0.00"
        className="w-16 px-1.5 py-0.5 text-[11px] rounded border border-stone-300 dark:border-white/5 bg-white dark:bg-ink-900"
      />
      <span className="text-[10px] text-gray-400">%</span>
      <button
        onClick={save} disabled={pending}
        className="text-[10px] font-bold text-brand-green hover:underline disabled:opacity-60"
      >{pending ? "…" : "Save"}</button>
      <button
        onClick={() => setOpen(false)}
        className="text-[10px] text-gray-400 hover:underline"
      >×</button>
    </div>
  );
}

// ─── Inline payoff slider ─────────────────────────────────────────────────
// Amortization math lives in lib/interest/payoff so it can be unit-tested.

interface PayoffSliderProps {
  balanceCents: number;
  aprBps:       number;        // > 0
  // Baseline monthly payment — if no minimum is tracked we assume 2% of
  // balance, which is the typical CC issuer minimum and lets the slider
  // demonstrate impact even without /app/goals data.
  baselineMonthlyCents: number;
}

export function PayoffSlider(p: PayoffSliderProps) {
  // Scale slider max to ~50% of balance (sensible upper bound) or $2k,
  // whichever is larger, so the slider is useful on both small CC balances
  // and large student / auto loans.
  const sliderMax = Math.max(500, Math.min(2000, Math.round(p.balanceCents / 200 / 25) * 25));
  const step = sliderMax <= 500 ? 25 : 50;

  const [extra, setExtra] = useState(0);
  const [inputVal, setInputVal] = useState("0");

  const result = useMemo(() => {
    const base = amortize(p.balanceCents, p.aprBps, p.baselineMonthlyCents);
    const withExtra = amortize(p.balanceCents, p.aprBps, p.baselineMonthlyCents + extra * 100);
    return { base, withExtra };
  }, [p.balanceCents, p.aprBps, p.baselineMonthlyCents, extra]);

  const interestSavedCents =
    result.base && result.withExtra
      ? Math.max(0, result.base.interestCents - result.withExtra.interestCents)
      : 0;
  const monthsSaved =
    result.base && result.withExtra
      ? Math.max(0, result.base.months - result.withExtra.months)
      : 0;
  const yearsSaved = monthsSaved >= 12
    ? `${Math.floor(monthsSaved / 12)} yr${Math.floor(monthsSaved / 12) !== 1 ? "s" : ""}${monthsSaved % 12 > 0 ? ` ${monthsSaved % 12} mo` : ""}`
    : monthsSaved > 0 ? `${monthsSaved} mo` : null;

  function handleSlider(v: number) {
    setExtra(v);
    setInputVal(String(v));
  }

  function handleInput(raw: string) {
    setInputVal(raw);
    const n = Number(raw.replace(/[^0-9]/g, ""));
    if (Number.isFinite(n) && n >= 0) setExtra(Math.min(n, sliderMax * 2));
  }

  return (
    <div className="mt-3 pt-3 border-t border-amber-200 dark:border-amber-900">
      <div className="flex items-center justify-between mb-2 gap-2">
        <label className="text-xs font-semibold text-amber-700 dark:text-amber-300 shrink-0">
          Extra payment / mo
        </label>
        <div className="flex items-center gap-1">
          <span className="text-[11px] text-amber-700/70 dark:text-amber-300/70">$</span>
          <input
            type="text" inputMode="numeric" value={inputVal} maxLength={6}
            aria-label="Extra monthly payment in dollars"
            onChange={(e) => handleInput(e.target.value)}
            className="w-16 px-1.5 py-0.5 text-xs rounded border border-amber-300 dark:border-amber-800 bg-white dark:bg-ink-900 text-amber-900 dark:text-amber-100 text-right"
          />
        </div>
      </div>
      <input
        type="range" min={0} max={sliderMax} step={step} value={Math.min(extra, sliderMax)}
        onChange={(e) => handleSlider(Number(e.target.value))}
        className="w-full accent-amber-600"
        aria-label="Extra monthly payment slider"
      />
      <div className="flex justify-between text-[10px] text-amber-700/60 dark:text-amber-300/60 mt-1">
        <span>$0</span>
        <span className="text-[10px] text-amber-700/50 dark:text-amber-300/50">baseline {fmt(p.baselineMonthlyCents)}/mo</span>
        <span>${sliderMax}</span>
      </div>
      {extra > 0 && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          {result.withExtra && (
            <>
              <div className="bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2 text-center">
                <p className="text-[10px] text-amber-700/70 dark:text-amber-300/70 uppercase tracking-wider font-semibold">Paid off in</p>
                <p className="text-sm font-bold text-amber-800 dark:text-amber-200">{result.withExtra.months} mo</p>
                {yearsSaved && <p className="text-[10px] text-amber-600 dark:text-amber-400">{yearsSaved} sooner</p>}
              </div>
              {interestSavedCents > 0 && (
                <div className="bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2 text-center">
                  <p className="text-[10px] text-amber-700/70 dark:text-amber-300/70 uppercase tracking-wider font-semibold">Interest Saved</p>
                  <p className="text-sm font-bold text-amber-800 dark:text-amber-200">{fmt(interestSavedCents)}</p>
                </div>
              )}
            </>
          )}
          {!result.withExtra && (
            <p className="col-span-2 text-xs text-amber-700 dark:text-amber-300">
              Payment doesn&apos;t cover interest — set APR on /app/goals for a precise plan.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

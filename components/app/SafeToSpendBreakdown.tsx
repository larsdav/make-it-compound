"use client";

/**
 * Safe-to-Spend breakdown — the tap-to-see-the-math behind the hero number.
 *
 * Replaces the old hover-only `title` tooltip (invisible on touch, and it
 * described the formula without the user's actual dollars). Opens a small
 * panel with the real line items so "where does this number come from?" is
 * answered in place — the same explain-the-number rule as the health-score
 * modal (specs/budgets-goals-debts.md §Budget health score). Informational
 * only.
 */

import { useEffect, useRef, useState } from "react";
import { fmtCents as fmt } from "@/lib/format";

interface DefaultParts {
  kind:               "default";
  incomeCents:        number;
  spentCents:         number;
  upcomingBillsCents: number;
  earmarkedCents:     number;
}

interface PyfParts {
  kind:                "pyf";
  incomeCents:         number;
  savingsTargetCents:  number;
  availableCents:      number;
  spentCents:          number;
}

export type SafeToSpendParts = DefaultParts | PyfParts;

export function SafeToSpendBreakdown({
  parts,
  totalCents,
  monthLabel,
}: {
  parts:      SafeToSpendParts;
  totalCents: number;
  monthLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const rows: Array<{ label: string; cents: number; sign: "+" | "−" | "=" }> =
    parts.kind === "pyf"
      ? [
          { label: "Monthly income",          cents: parts.incomeCents,        sign: "+" },
          { label: "Savings target (first)",  cents: parts.savingsTargetCents, sign: "−" },
          { label: "Spending room",           cents: parts.availableCents,     sign: "=" },
          { label: `Spent so far in ${monthLabel}`, cents: parts.spentCents,   sign: "−" },
        ]
      : [
          { label: `${monthLabel} income so far`,   cents: parts.incomeCents,        sign: "+" },
          { label: "Spent so far",                  cents: parts.spentCents,         sign: "−" },
          { label: "Upcoming bills still due",      cents: parts.upcomingBillsCents, sign: "−" },
          { label: "Set aside for goals",           cents: parts.earmarkedCents,     sign: "−" },
        ];

  return (
    <span className="relative inline-block align-middle">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Show how this number is calculated"
        className="ml-1.5 inline-flex items-center justify-center w-4 h-4 rounded-full bg-current/20 text-[9px] font-bold align-middle focus:outline-none focus:ring-2 focus:ring-current"
      >
        ?
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Safe to spend breakdown"
          className="absolute left-1/2 -translate-x-1/2 sm:left-0 sm:translate-x-0 top-6 z-30 w-64 rounded-xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-750 shadow-lg p-3.5 text-left normal-case tracking-normal"
        >
          <dl className="space-y-1.5">
            {rows.map((r) => (
              <div
                key={r.label}
                className={`flex items-baseline justify-between gap-3 ${r.sign === "=" ? "pt-1.5 border-t border-stone-100 dark:border-white/8" : ""}`}
              >
                <dt className={`text-xs ${r.sign === "=" ? "font-semibold text-brand-black dark:text-ink-50" : "font-normal text-gray-600 dark:text-ink-50/80"}`}>
                  {r.label}
                </dt>
                <dd className="text-xs font-semibold tabular-nums text-brand-black dark:text-ink-50 shrink-0">
                  {r.sign === "−" ? "−" : ""}{fmt(r.cents)}
                </dd>
              </div>
            ))}
            <div className="flex items-baseline justify-between gap-3 pt-1.5 border-t border-stone-200 dark:border-white/10">
              <dt className="text-xs font-bold text-brand-black dark:text-ink-50">
                {totalCents >= 0 ? (parts.kind === "pyf" ? "Available to spend" : "Safe to spend") : "Over your plan"}
              </dt>
              <dd className={`text-xs font-bold tabular-nums shrink-0 ${totalCents >= 0 ? "text-brand-black dark:text-ink-50" : "text-rose-600 dark:text-rose-400"}`}>
                {fmt(totalCents)}
              </dd>
            </div>
          </dl>
          <p className="text-[11px] leading-snug text-gray-400 dark:text-ink-50/50 mt-2.5 font-normal">
            Estimate from synced accounts and categorization — not a guarantee of available funds.
          </p>
        </div>
      )}
    </span>
  );
}

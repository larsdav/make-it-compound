"use client";

import { useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import type { PayYourselfFirstTargetTypeWire } from "@/schemas/api/responses";
import { parseDollarsToCents, centsToDollarInput } from "./currency";
import { notifyTargetsSaved } from "./targets-refresh";

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

/**
 * Pay Yourself First savings-target editor — the method's one editable
 * number, inline on /app/budget. Saves through the onboarding savings-target
 * route, which recomputes both derived values (savings_target_cents,
 * available_to_spend_cents) on every save — never trusted stale (Sprint 6
 * rule). Available-to-spend stays income − target, nothing else.
 */
export default function PayYourselfFirstTargetEditor({
  monthlyIncomeCents,
  initialTargetType,
  initialTargetValue,
  initialTargetCents,
}: {
  monthlyIncomeCents: number | null;
  initialTargetType: PayYourselfFirstTargetTypeWire;
  initialTargetValue: number;
  initialTargetCents: number;
}) {
  const [targetType, setTargetType] = useState<PayYourselfFirstTargetTypeWire>(initialTargetType);
  const [amountInput, setAmountInput] = useState(
    initialTargetType === "fixed_amount" ? centsToDollarInput(initialTargetValue) : "",
  );
  const [pctInput, setPctInput] = useState(
    initialTargetType === "percentage" ? String(initialTargetValue) : "",
  );
  const [savedTargetCents, setSavedTargetCents] = useState(initialTargetCents);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    let value: number | null;
    if (targetType === "fixed_amount") {
      value = parseDollarsToCents(amountInput);
      if (value === null || value <= 0) { toast.error("Enter a valid dollar amount"); return; }
      if (monthlyIncomeCents !== null && value >= monthlyIncomeCents) {
        toast.error("Your savings target can't exceed your income");
        return;
      }
    } else {
      const pct = Number(pctInput);
      if (!Number.isInteger(pct) || pct < 1 || pct > 95) {
        toast.error("Pick a savings percentage between 1 and 95");
        return;
      }
      value = pct;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/onboarding/pay-yourself-first/savings-target", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ savings_target_type: targetType, savings_target_value: value }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(data?.error ?? "Couldn't save your savings target. Please try again.");
        return;
      }
      const body = (await res.json()) as { savingsTargetCents: number; availableToSpendCents: number };
      setSavedTargetCents(body.savingsTargetCents);
      toast.success(
        `Savings target updated — ${fmtCentsRound(body.availableToSpendCents)}/mo available to spend`,
      );
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <p className="text-sm font-bold text-brand-black dark:text-ink-50">Savings target</p>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 mb-4">
        Current target: {fmtCentsRound(savedTargetCents)}/month — savings come out first; everything
        after that is yours to spend.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl border border-stone-200 dark:border-white/8 overflow-hidden" role="radiogroup" aria-label="Savings target type">
          {([
            { key: "fixed_amount", label: "Dollar amount" },
            { key: "percentage",   label: "% of income" },
          ] as const).map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={targetType === key}
              onClick={() => setTargetType(key)}
              className={`px-3 py-2 text-sm font-semibold min-h-[40px] transition-colors ${
                targetType === key
                  ? "bg-brand-green dark:bg-pine-deep text-white"
                  : "bg-white dark:bg-ink-700 text-gray-600 dark:text-ink-50/80"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {targetType === "fixed_amount" ? (
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
            <input
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              aria-label="Monthly savings target in dollars"
              className={`${inputClass} w-32 pl-7`}
            />
          </div>
        ) : (
          <div className="relative">
            <input
              type="text"
              inputMode="numeric"
              value={pctInput}
              onChange={(e) => setPctInput(e.target.value)}
              aria-label="Savings target as a percentage of income"
              className={`${inputClass} w-24 pr-7`}
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">%</span>
          </div>
        )}
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

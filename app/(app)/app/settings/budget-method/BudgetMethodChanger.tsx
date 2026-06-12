"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { BudgetMethodWire, BudgetMethodChangeResponse } from "@/schemas/api/responses";

interface MethodOption {
  method:      BudgetMethodWire;
  name:        string;
  description: string;
  goodFor:     string;
  available:   boolean;
  unavailableReason?: "requires_coach" | "no_coach_template" | null;
}

const UNAVAILABLE_COPY: Record<"requires_coach" | "no_coach_template", string> = {
  requires_coach:    "Requires a coach — connect with one to unlock this method",
  no_coach_template: "Your coach hasn't set up a custom template yet — ask them to create one",
};

/**
 * The self-serve "Change method" flow on /app/settings/budget-method
 * (Sprint 5). Collapsed: a single button. Expanded: a picker of the OTHER
 * methods (current excluded), the archive warning, and confirm/cancel.
 * Confirm posts /api/budget-method/change and follows the server's
 * redirectTo — the restore-offer interstitial when a prior setup for the
 * chosen method exists, else that method's onboarding flow. Closing the
 * panel without confirming changes nothing.
 */
export default function BudgetMethodChanger({
  currentMethodName,
  methods,
}: {
  currentMethodName: string;
  methods: MethodOption[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<BudgetMethodWire | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedOption = methods.find((m) => m.method === selected) ?? null;

  async function handleConfirm() {
    if (!selected || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/budget-method/change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ budgetMethod: selected }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
        if (data?.code === "coach_controls_method") {
          toast.error("Your coach manages your budget method — bring it up in your next session.");
        } else {
          toast.error(data?.error ?? "Couldn't change your budget method. Please try again.");
        }
        setSubmitting(false);
        return;
      }
      const data = (await res.json()) as BudgetMethodChangeResponse;
      router.push(data.redirectTo);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity min-h-[40px]"
      >
        Change method
      </button>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm font-bold text-brand-black dark:text-ink-50">
        Switch from {currentMethodName}
      </p>

      <div className="space-y-2" role="radiogroup" aria-label="New budget method">
        {methods.map((m) => {
          const isSelected = selected === m.method;
          return (
            <button
              key={m.method}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={!m.available}
              onClick={() => setSelected(m.method)}
              className={`w-full text-left rounded-xl border p-4 transition-colors min-h-[44px] ${
                isSelected
                  ? "border-brand-green dark:border-pine bg-brand-green/5 dark:bg-pine/10"
                  : "border-stone-200/70 dark:border-white/8 hover:border-stone-300 dark:hover:bg-ink-750"
              } ${m.available ? "" : "opacity-50 cursor-not-allowed"}`}
            >
              <p className="text-sm font-bold text-brand-black dark:text-ink-50">
                {m.name}
                {!m.available && (
                  <span className="ml-2 text-xs font-semibold text-gray-400">
                    {m.unavailableReason
                      ? UNAVAILABLE_COPY[m.unavailableReason]
                      : "Requires a coach with a published framework"}
                  </span>
                )}
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 leading-relaxed">{m.description}</p>
              <p className="text-xs text-gray-400 mt-0.5">{m.goodFor}</p>
            </button>
          );
        })}
      </div>

      {selectedOption && (
        <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-4 py-3">
          <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed">
            Switching methods will archive your current{" "}{currentMethodName}{" "}setup. Your
            transaction history stays intact. If you switch back later, we&apos;ll offer to
            restore your previous setup.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleConfirm}
          disabled={!selectedOption || submitting}
          className="px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]"
        >
          {submitting
            ? "Switching…"
            : selectedOption
              ? `Switch to ${selectedOption.name}`
              : "Switch method"}
        </button>
        <button
          type="button"
          onClick={() => { setOpen(false); setSelected(null); }}
          disabled={submitting}
          className="px-4 py-2 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors disabled:opacity-50 min-h-[40px]"
        >
          Keep my current setup
        </button>
      </div>
    </div>
  );
}

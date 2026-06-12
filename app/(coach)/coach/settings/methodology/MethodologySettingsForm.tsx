"use client";

/**
 * Coach methodology settings form — radio cards for the default method
 * (unavailable methods render disabled with "Coming soon") + the
 * "let clients choose" toggle. Saves via POST /api/coach/settings/methodology
 * (the same REST surface mobile consumes).
 */

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { BUDGET_METHOD_INFO, METHOD_PICKER_ORDER, type BudgetMethod } from "@/lib/budget-methods/types";

/** Coach-facing positioning notes shown under a method's shared description. */
const COACH_NOTE: Partial<Record<BudgetMethod, string>> = {
  pay_yourself_first: "Best for clients new to budgeting or those who've struggled to stick to a budget before.",
};

export default function MethodologySettingsForm({
  initialDefaultMethod,
  initialAllowClientChoice,
  availableMethods,
}: {
  initialDefaultMethod: BudgetMethod;
  initialAllowClientChoice: boolean;
  availableMethods: BudgetMethod[];
}) {
  const [method, setMethod] = useState<BudgetMethod>(initialDefaultMethod);
  const [allowChoice, setAllowChoice] = useState(initialAllowClientChoice);
  const [saving, setSaving] = useState(false);
  const dirty = method !== initialDefaultMethod || allowChoice !== initialAllowClientChoice;

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/coach/settings/methodology", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ defaultBudgetMethod: method, allowClientChoice: allowChoice }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your methodology settings. Please try again.");
        return;
      }
      toast.success("Methodology settings saved");
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Default method */}
      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Default Method for New Clients</h2>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
          New invites and new connections start on this method. Existing clients keep
          theirs — change it per client from their plan panel if needed.
        </p>
        <div role="radiogroup" aria-label="Default budget method" className="grid sm:grid-cols-2 gap-3">
          {METHOD_PICKER_ORDER.map((m) => {
            const info = BUDGET_METHOD_INFO[m];
            const available = availableMethods.includes(m);
            const selected = method === m;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!available}
                onClick={() => setMethod(m)}
                className={`text-left rounded-2xl border p-4 min-h-[44px] transition-colors ${
                  selected
                    ? "border-brand-green ring-2 ring-brand-green/30 bg-brand-green/5 dark:bg-emerald-400/5"
                    : "border-stone-200 dark:border-white/8 hover:border-brand-green"
                } ${!available ? "opacity-50 cursor-not-allowed hover:border-stone-200" : ""}`}
              >
                <p className="text-sm font-bold text-brand-black dark:text-ink-50 flex items-center gap-2">
                  {info.name}
                  {!available && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50/65">
                      Coming soon
                    </span>
                  )}
                </p>
                <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1 leading-relaxed">{info.description}</p>
                {COACH_NOTE[m] && (
                  <p className="text-xs text-gray-400 dark:text-ink-50/45 mt-1 leading-relaxed">{COACH_NOTE[m]}</p>
                )}
              </button>
            );
          })}
        </div>
        {availableMethods.includes("custom") && (
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-3">
            Custom is your own framework — define its buckets in the{" "}
            <Link href="/coach/settings/methodology/custom" className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
              custom method builder
            </Link>
            . New clients can&apos;t start on it until your template is active.
          </p>
        )}
      </section>

      {/* Client choice toggle */}
      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Let Clients Choose Their Own Method</h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
              Off: clients you invite skip the method picker and start on your default.
              On: they see the picker with your default highlighted as your recommendation.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={allowChoice}
            aria-label="Let clients choose their own method"
            onClick={() => setAllowChoice((v) => !v)}
            className={`relative shrink-0 h-7 w-12 rounded-full transition-colors min-h-[28px] ${
              allowChoice ? "bg-brand-green dark:bg-pine-deep" : "bg-stone-300 dark:bg-ink-700"
            }`}
          >
            {/* left-0.5 anchors the knob — without it the absolute span sits at
                the button's CENTERED static position (UA text-align) and the
                on-state translate pushed it out of the track. */}
            <span
              className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                allowChoice ? "translate-x-5" : "translate-x-0"
              }`}
              aria-hidden
            />
          </button>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !dirty}
          className="px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
      </div>
    </div>
  );
}

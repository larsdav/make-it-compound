"use client";

/**
 * Budget-method picker cards. Available methods get a "Pick this" button;
 * locked ones render non-selectable with a lock icon and an explanation —
 * custom without a coach ('requires_coach') or with a coach who hasn't
 * published a template ('no_coach_template') — falling back to "Coming soon"
 * when no reason is given. When the user's coach allows client choice, the
 * coach's default carries a "Your coach recommends this" ribbon and is
 * visually pre-highlighted.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { METHOD_ONBOARDING_PATH, IMPLEMENTED_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";
import Button from "@/components/ui/Button";
import Heading from "@/components/ui/Heading";
import MethodQuiz from "@/components/budget-methods/MethodQuiz";
import LearnMoreLink from "@/components/ui/LearnMoreLink";

type UnavailableReason = "requires_coach" | "no_coach_template";

const UNAVAILABLE_COPY: Record<UnavailableReason, string> = {
  requires_coach:    "Custom budgeting requires a coach. Connect with a coach to unlock this method.",
  no_coach_template: "Your coach hasn't set up a custom template yet. Ask them to create one in their Compound settings.",
};

interface MethodCard {
  method: BudgetMethod;
  name: string;
  description: string;
  goodFor: string;
  available: boolean;
  unavailableReason?: UnavailableReason | null;
}

export default function MethodPicker({
  methods,
  coachRecommended,
  endpoint = "/api/onboarding/method",
  heading = "How do you want to budget?",
  subheading = "Pick the approach that fits how you think about money. You can always change it later with your coach.",
  footnote = null,
}: {
  methods: MethodCard[];
  coachRecommended: BudgetMethod | null;
  /** Selection POST target — the welcome-back interstitial posts to the
   *  migration initialize route instead of the onboarding one. */
  endpoint?: string;
  heading?: string;
  subheading?: string;
  /** Reassurance copy under the cards (welcome-back interstitial). */
  footnote?: string | null;
}) {
  const router = useRouter();
  const [picking, setPicking] = useState<BudgetMethod | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(method: BudgetMethod) {
    setPicking(method);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ budgetMethod: method }),
      });
      if (!res.ok) {
        setError(GENERIC_ERRORS.unreachable);
        setPicking(null);
        return;
      }
      const path = (IMPLEMENTED_METHODS as readonly string[]).includes(method)
        ? METHOD_ONBOARDING_PATH[method as (typeof IMPLEMENTED_METHODS)[number]]
        : "/app";
      router.push(path);
    } catch {
      setError(GENERIC_ERRORS.unreachable);
      setPicking(null);
    }
  }

  return (
    <div className="w-full max-w-3xl">
      <div className="text-center mb-8">
        <Heading level={2} className="mb-2">{heading}</Heading>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-2">{subheading}</p>
        <LearnMoreLink concept="budget-methods" className="justify-center" />
      </div>

      {error && (
        <p className="mb-4 text-center text-sm text-rose-600 dark:text-rose-400" role="alert">{error}</p>
      )}

      <MethodQuiz
        availableMethods={methods.filter((m) => m.available).map((m) => m.method)}
        onSelect={(method) => void pick(method)}
        disabled={picking !== null}
      />

      <div className="grid sm:grid-cols-2 gap-4">
        {methods.map((m) => {
          const recommended = m.method === coachRecommended;
          return (
            <div
              key={m.method}
              className={`bg-white dark:bg-ink-800 rounded-2xl border shadow-sm p-6 flex flex-col ${
                recommended
                  ? "border-brand-green ring-2 ring-brand-green/30"
                  : "border-stone-200/70 dark:border-white/8"
              } ${!m.available ? "opacity-60 cursor-not-allowed" : ""}`}
            >
              {recommended && (
                <span className="self-start inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-green/10 text-brand-green dark:bg-emerald-400/10 dark:text-emerald-400 mb-2">
                  Your coach recommends this
                </span>
              )}
              <h2 className="text-base font-bold text-brand-black dark:text-ink-50 mb-1.5">{m.name}</h2>
              <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-2">{m.description}</p>
              <p className="text-xs text-gray-400 dark:text-ink-50/45 mb-5">{m.goodFor}</p>
              <div className="mt-auto">
                {m.available ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => void pick(m.method)}
                    loading={picking === m.method}
                    disabled={picking !== null}
                    className="min-h-[44px]"
                  >
                    {picking === m.method ? "Setting up…" : "Pick this"}
                  </Button>
                ) : m.unavailableReason ? (
                  <div
                    className="flex items-start gap-2 px-3 py-2 rounded-xl bg-stone-100 dark:bg-ink-750 min-h-[44px]"
                    title={UNAVAILABLE_COPY[m.unavailableReason]}
                  >
                    <svg aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0 text-gray-400 dark:text-ink-50/50" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                    <span className="text-xs font-medium text-gray-500 dark:text-ink-50/65 leading-relaxed">
                      {UNAVAILABLE_COPY[m.unavailableReason]}
                    </span>
                  </div>
                ) : (
                  <span className="inline-flex items-center px-3 py-2 rounded-xl bg-stone-100 dark:bg-ink-750 text-xs font-semibold text-gray-500 dark:text-ink-50/65 min-h-[44px]">
                    Coming soon
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {footnote && (
        <p className="mt-6 text-center text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          {footnote}
        </p>
      )}
    </div>
  );
}

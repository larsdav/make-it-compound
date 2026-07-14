"use client";

import { useMemo, useState } from "react";
import { BUDGET_METHOD_INFO, type BudgetMethod } from "@/lib/budget-methods/types";
import { QUESTIONS, recommendMethod, type QuizAnswers } from "@/lib/budget-methods/quiz";
import CollapsibleSection from "@/components/ui/CollapsibleSection";
import RadioCards from "@/components/ui/RadioCards";
import Button from "@/components/ui/Button";

/**
 * "Not sure? Answer 3 questions" — a collapsible mini-quiz that lives inside
 * the consumer method picker (/app/onboarding/method and /app/welcome-back,
 * via MethodPicker.tsx). Fully deterministic (lib/budget-methods/quiz.ts) —
 * no AI call. Only ever recommends a method the caller says is available to
 * this user (never `custom`, which needs a coach template).
 */
export default function MethodQuiz({
  availableMethods,
  onSelect,
  disabled = false,
}: {
  /** Methods this user can actually pick right now (mirrors the picker
   *  page's `available` cards) — the quiz never recommends outside this set. */
  availableMethods: readonly BudgetMethod[];
  /** Selects the recommended method in the parent picker (same action as
   *  clicking that method's own "Pick this" button). */
  onSelect: (method: BudgetMethod) => void;
  /** True while a selection is already in flight elsewhere on the page. */
  disabled?: boolean;
}) {
  const [answers, setAnswers] = useState<Partial<QuizAnswers>>({});

  const complete =
    answers.dollarStyle !== undefined && answers.time !== undefined && answers.goal !== undefined;

  const recommendation = useMemo(() => {
    if (!complete) return null;
    const result = recommendMethod(answers as QuizAnswers);
    // Defensive fallback: the quiz's rule table only ever returns methods
    // that are always selectable (never custom), but guard against a caller
    // passing a narrower availableMethods list anyway.
    if (availableMethods.includes(result.method)) return result;
    return availableMethods.includes("plan_ahead") ? { ...result, method: "plan_ahead" as const } : null;
  }, [complete, answers, availableMethods]);

  function answer<K extends keyof QuizAnswers>(question: K, value: QuizAnswers[K]) {
    setAnswers((prev) => ({ ...prev, [question]: value }));
  }

  const info = recommendation ? BUDGET_METHOD_INFO[recommendation.method] : null;

  return (
    <CollapsibleSection
      title="Not sure? Answer 3 questions"
      className="mb-6"
      bodyClassName="px-5 pb-5 pt-4 space-y-6 border-t border-stone-200/70 dark:border-white/8"
    >
      {QUESTIONS.map((q) => (
        <RadioCards
          key={q.id}
          name={`method-quiz-${q.id}`}
          label={q.prompt}
          value={answers[q.id]}
          onChange={(value) => answer(q.id, value as QuizAnswers[typeof q.id])}
          options={q.options.map((opt) => ({ value: opt.id, title: opt.label }))}
        />
      ))}

      {recommendation && info && (
        <div
          className="rounded-2xl border border-brand-green dark:border-mint bg-brand-green-light dark:bg-mint/10 p-4"
          aria-live="polite"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-green dark:text-mint mb-1">
            Based on your answers
          </p>
          <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">{info.name}</h3>
          <p className="text-sm text-gray-600 dark:text-ink-50/70 leading-relaxed mb-4">
            {recommendation.why}
          </p>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => onSelect(recommendation.method)}
            disabled={disabled}
            className="min-h-[44px]"
          >
            {`Use ${info.name}`}
          </Button>
        </div>
      )}
    </CollapsibleSection>
  );
}

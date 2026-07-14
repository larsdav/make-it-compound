/**
 * "Help me choose" mini-quiz for the consumer budget-method picker
 * (/app/onboarding/method — see MethodQuiz.tsx). Three questions, a fully
 * deterministic rule table, NO AI call. Only recommends a method a client
 * can actually self-select — never `custom` (that always requires a coach
 * template, gated separately in the picker page).
 *
 * Client-facing copy rule (CLAUDE.md "Budget methods are first-class"):
 * this file never hardcodes a method's display name — `recommendMethod`'s
 * `why` explains the REASONING only; callers render the method's name via
 * `BUDGET_METHOD_INFO`. The trademarked "Plan Ahead Method" name never
 * appears here or anywhere in client UI.
 */

import type { BudgetMethod } from "./types";

export type QuizDollarStyleAnswer = "give_each_dollar_job" | "set_targets_per_category" | "big_buckets";
export type QuizTimeAnswer = "ten_plus" | "few_minutes" | "minimal";
export type QuizGoalAnswer = "control_overspending" | "save_first" | "see_where_it_goes";

export interface QuizAnswers {
  dollarStyle: QuizDollarStyleAnswer;
  time: QuizTimeAnswer;
  goal: QuizGoalAnswer;
}

interface QuizOption<T extends string> {
  id: T;
  label: string;
}

interface QuizQuestion<K extends keyof QuizAnswers> {
  id: K;
  prompt: string;
  options: readonly QuizOption<QuizAnswers[K]>[];
}

/** The three quiz questions, in display order. Typed so every option id is a
 *  valid QuizAnswers value — a typo here would fail to compile. */
export const QUESTIONS: readonly [
  QuizQuestion<"dollarStyle">,
  QuizQuestion<"time">,
  QuizQuestion<"goal">,
] = [
  {
    id:     "dollarStyle",
    prompt: "How do you want to handle every dollar?",
    options: [
      { id: "give_each_dollar_job",      label: "Give each dollar a job" },
      { id: "set_targets_per_category",  label: "Set targets per category" },
      { id: "big_buckets",               label: "Keep it simple with big buckets" },
    ],
  },
  {
    id:     "time",
    prompt: "How much time do you want to spend on it weekly?",
    options: [
      { id: "ten_plus",     label: "10+ minutes" },
      { id: "few_minutes",  label: "A few minutes" },
      { id: "minimal",      label: "As little as possible" },
    ],
  },
  {
    id:     "goal",
    prompt: "What's the bigger goal right now?",
    options: [
      { id: "control_overspending",  label: "Control overspending" },
      { id: "save_first",            label: "Save first, automatically" },
      { id: "see_where_it_goes",     label: "Just see where money goes" },
    ],
  },
];

export interface QuizRecommendation {
  method: BudgetMethod;
  /** One-sentence, methodology-neutral reasoning — never a method's display
   *  name (callers already show that via BUDGET_METHOD_INFO). */
  why: string;
}

/**
 * Deterministic recommendation — a fixed, ordered rule table (first match
 * wins), never a scored/AI heuristic. Every one of the 3×3×3 = 27 answer
 * combinations falls through to a rule; the final `else` is the catch-all
 * default, never `custom` (quiz never recommends the coach-only method).
 *
 * Rule order, most-specific first:
 *  1. every-dollar-a-job + 10+ min/week           → zero-based
 *  2. save-first goal + as-little-time-as-possible → pay yourself first
 *  3. control-overspending goal                    → envelope
 *  4. big-buckets dollar style                      → 50/30/20
 *  5. everything else (the moderate-structure middle) → three-buckets (plan_ahead)
 */
export function recommendMethod(answers: QuizAnswers): QuizRecommendation {
  const { dollarStyle, time, goal } = answers;

  if (dollarStyle === "give_each_dollar_job" && time === "ten_plus") {
    return {
      method: "zero_based",
      why: "You want every dollar assigned to a job and you've got real time each week to manage it — that's exactly what a hands-on, every-dollar budget is built for.",
    };
  }

  if (goal === "save_first" && time === "minimal") {
    return {
      method: "pay_yourself_first",
      why: "You'd rather save automatically and spend the rest freely than track every purchase — one savings number, no categories, no weekly upkeep.",
    };
  }

  if (goal === "control_overspending") {
    return {
      method: "envelope",
      why: "Keeping spending in check is the priority — a running balance per category makes overspending obvious right away, before it happens.",
    };
  }

  if (dollarStyle === "big_buckets") {
    return {
      method: "fifty_thirty_twenty",
      why: "You want a simple split, not a lot of categories to maintain — a fixed percentage across needs, wants, and savings keeps it easy.",
    };
  }

  return {
    method: "plan_ahead",
    why: "You want some structure — fixed bills, day-to-day spending, and savings kept separate — without tracking every single dollar.",
  };
}

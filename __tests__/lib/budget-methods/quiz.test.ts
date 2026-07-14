/**
 * "Help me choose" mini-quiz — deterministic, no AI call
 * (lib/budget-methods/quiz.ts). Pins the rule table's example combinations
 * from the task brief and asserts every one of the 3×3×3 answer
 * combinations resolves to a valid, user-selectable method (never
 * `custom`, which always needs a coach template).
 */

import { BUDGET_METHOD_INFO, IMPLEMENTED_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";
import {
  QUESTIONS,
  recommendMethod,
  type QuizAnswers,
  type QuizDollarStyleAnswer,
  type QuizTimeAnswer,
  type QuizGoalAnswer,
} from "@/lib/budget-methods/quiz";

const DOLLAR_STYLES: QuizDollarStyleAnswer[] = ["give_each_dollar_job", "set_targets_per_category", "big_buckets"];
const TIMES: QuizTimeAnswer[] = ["ten_plus", "few_minutes", "minimal"];
const GOALS: QuizGoalAnswer[] = ["control_overspending", "save_first", "see_where_it_goes"];

const SELECTABLE_METHODS: BudgetMethod[] = IMPLEMENTED_METHODS.filter(
  (m) => m !== "custom",
) as BudgetMethod[];

function allCombinations(): QuizAnswers[] {
  const combos: QuizAnswers[] = [];
  for (const dollarStyle of DOLLAR_STYLES) {
    for (const time of TIMES) {
      for (const goal of GOALS) {
        combos.push({ dollarStyle, time, goal });
      }
    }
  }
  return combos;
}

describe("QUESTIONS", () => {
  it("has exactly 3 questions, each with 3 options", () => {
    expect(QUESTIONS).toHaveLength(3);
    for (const q of QUESTIONS) {
      expect(q.options).toHaveLength(3);
      expect(typeof q.prompt).toBe("string");
      expect(q.prompt.length).toBeGreaterThan(0);
    }
  });

  it("question ids match the QuizAnswers shape", () => {
    expect(QUESTIONS.map((q) => q.id)).toEqual(["dollarStyle", "time", "goal"]);
  });
});

describe("recommendMethod — every answer combination", () => {
  const combos = allCombinations();

  it("covers all 27 combinations", () => {
    expect(combos).toHaveLength(27);
  });

  it.each(combos)("maps %o to a valid, user-selectable method", (answers) => {
    const { method, why } = recommendMethod(answers);
    expect(SELECTABLE_METHODS).toContain(method);
    expect(method).not.toBe("custom");
    expect(typeof why).toBe("string");
    expect(why.length).toBeGreaterThan(0);
    // Reasoning is methodology-neutral: never leaks the trademarked name.
    expect(why).not.toMatch(/plan ahead method/i);
    // BUDGET_METHOD_INFO must have display copy for whatever it recommends.
    expect(BUDGET_METHOD_INFO[method]).toBeDefined();
  });
});

describe("recommendMethod — the task brief's example pairings", () => {
  it("every-dollar-a-job + 10+ min/week -> zero-based", () => {
    const combos = TIMES.length; // sanity no-op to keep GOALS referenced below
    expect(combos).toBeGreaterThan(0);
    for (const goal of GOALS) {
      expect(
        recommendMethod({ dollarStyle: "give_each_dollar_job", time: "ten_plus", goal }).method,
      ).toBe("zero_based");
    }
  });

  it("save-first goal + minimal time -> pay yourself first", () => {
    for (const dollarStyle of DOLLAR_STYLES) {
      expect(
        recommendMethod({ dollarStyle, time: "minimal", goal: "save_first" }).method,
      ).toBe("pay_yourself_first");
    }
  });

  it("control-overspending goal -> envelope (outside the zero-based combo)", () => {
    for (const dollarStyle of DOLLAR_STYLES) {
      for (const time of TIMES) {
        if (dollarStyle === "give_each_dollar_job" && time === "ten_plus") continue;
        expect(
          recommendMethod({ dollarStyle, time, goal: "control_overspending" }).method,
        ).toBe("envelope");
      }
    }
  });

  it("big-buckets dollar style -> 50/30/20 (outside the overspending/PYF combos)", () => {
    expect(
      recommendMethod({ dollarStyle: "big_buckets", time: "few_minutes", goal: "see_where_it_goes" }).method,
    ).toBe("fifty_thirty_twenty");
  });

  it("the moderate middle (no strong signal) -> plan_ahead (Three Buckets)", () => {
    const { method } = recommendMethod({
      dollarStyle: "set_targets_per_category",
      time:        "few_minutes",
      goal:        "see_where_it_goes",
    });
    expect(method).toBe("plan_ahead");
  });

  it("plan_ahead's display name is the neutral 'Three Buckets', never the trademarked name", () => {
    expect(BUDGET_METHOD_INFO.plan_ahead.name).toBe("Three Buckets");
    expect(BUDGET_METHOD_INFO.plan_ahead.name.toLowerCase()).not.toContain("plan ahead");
  });
});

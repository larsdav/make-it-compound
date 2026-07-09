import {
  QUIZ_QUESTIONS,
  QUIZ_METHOD_INFO,
  SIMPLICITY_ORDER,
  scoreQuiz,
  type QuizMethod,
} from "@/lib/calculators/budget-method-quiz";

const ALL_METHODS: QuizMethod[] = [
  "envelope",
  "zero_based",
  "fifty_thirty_twenty",
  "pay_yourself_first",
];

describe("budget-method quiz data", () => {
  it("has 8 questions, each offering all four methods exactly once", () => {
    expect(QUIZ_QUESTIONS).toHaveLength(8);
    for (const q of QUIZ_QUESTIONS) {
      expect(q.options).toHaveLength(4);
      expect(new Set(q.options.map((o) => o.method))).toEqual(new Set(ALL_METHODS));
    }
  });

  it("varies option order so no method owns a fixed position", () => {
    for (const method of ALL_METHODS) {
      const positions = new Set(
        QUIZ_QUESTIONS.map((q) => q.options.findIndex((o) => o.method === method)),
      );
      expect(positions.size).toBeGreaterThan(1);
    }
  });

  it("method slugs point at the live /budgeting-methods pages", () => {
    expect(ALL_METHODS.map((m) => QUIZ_METHOD_INFO[m].slug).sort()).toEqual(
      ["50-30-20", "envelope", "pay-yourself-first", "zero-based"].sort(),
    );
  });

  it("consumer copy never mentions the trademarked coach-only method name", () => {
    const allCopy = JSON.stringify({ QUIZ_QUESTIONS, QUIZ_METHOD_INFO });
    expect(allCopy).not.toMatch(/plan ahead method/i);
  });
});

describe("scoreQuiz", () => {
  it("picks the clear majority method", () => {
    const answers: QuizMethod[] = [
      "envelope",
      "envelope",
      "envelope",
      "envelope",
      "envelope",
      "zero_based",
      "fifty_thirty_twenty",
      "pay_yourself_first",
    ];
    const r = scoreQuiz(answers);
    expect(r.method).toBe("envelope");
    expect(r.counts.envelope).toBe(5);
    expect(r.isTie).toBe(false);
    expect(r.runnerUp).not.toBeNull();
  });

  it("a sweep has no runner-up", () => {
    const r = scoreQuiz(Array<QuizMethod>(8).fill("zero_based"));
    expect(r.method).toBe("zero_based");
    expect(r.isTie).toBe(false);
    expect(r.runnerUp).toBeNull();
  });

  it("breaks ties toward the simpler method (kit scoring-key rule)", () => {
    // 4× zero-based vs 4× 50/30/20 — the simpler 50/30/20 must win.
    const answers: QuizMethod[] = [
      "zero_based",
      "zero_based",
      "zero_based",
      "zero_based",
      "fifty_thirty_twenty",
      "fifty_thirty_twenty",
      "fifty_thirty_twenty",
      "fifty_thirty_twenty",
    ];
    const r = scoreQuiz(answers);
    expect(r.method).toBe("fifty_thirty_twenty");
    expect(r.isTie).toBe(true);
    expect(r.runnerUp).toBe("zero_based");
  });

  it("tie-break follows the full simplicity order for every pair", () => {
    for (let i = 0; i < SIMPLICITY_ORDER.length; i++) {
      for (let j = i + 1; j < SIMPLICITY_ORDER.length; j++) {
        const simpler = SIMPLICITY_ORDER[i]!;
        const stricter = SIMPLICITY_ORDER[j]!;
        const answers: QuizMethod[] = [
          ...Array<QuizMethod>(4).fill(stricter),
          ...Array<QuizMethod>(4).fill(simpler),
        ];
        const r = scoreQuiz(answers);
        expect(r.method).toBe(simpler);
        expect(r.isTie).toBe(true);
        expect(r.runnerUp).toBe(stricter);
      }
    }
  });

  it("counts every method and totals to the number of answers", () => {
    const answers: QuizMethod[] = [
      "envelope",
      "zero_based",
      "zero_based",
      "fifty_thirty_twenty",
      "pay_yourself_first",
      "pay_yourself_first",
      "pay_yourself_first",
      "envelope",
    ];
    const { counts, method } = scoreQuiz(answers);
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(8);
    expect(method).toBe("pay_yourself_first");
  });
});

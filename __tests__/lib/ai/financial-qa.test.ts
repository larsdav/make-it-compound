/**
 * lib/ai/financial-qa — unit tests
 *
 * Covers:
 *   - answerFinancialQuestion returns null on AI failure
 *   - "unknown" intent returns a canned help message without touching DB_LEDGER
 *   - spending_by_category intent queries DB_LEDGER with correct binds
 *   - income_vs_expenses intent runs the correct aggregation
 *   - period_comparison runs two parallel queries
 *   - top_merchants queries by merchant with correct binds
 *   - merchant_total uses the LIKE bind from merchantHint
 *   - getCategoriesForUser result drives classification prompt and result narration
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/categories-cache", () => ({
  getCategoriesForUser: jest.fn().mockResolvedValue([
    { id: "cat-dining",  name: "Dining",    icon: "🍔", color: "#f00", is_income: false },
    { id: "cat-grocery", name: "Groceries", icon: "🛒", color: "#0f0", is_income: false },
    { id: "cat-salary",  name: "Salary",    icon: "💰", color: "#00f", is_income: true  },
  ]),
}));

// Transfer category IDs — return empty so exclusion clause adds nothing.
jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds:  jest.fn().mockResolvedValue([]),
  transferExclusionClause: jest.fn().mockReturnValue({ sql: "", binds: [] }),
}));

import { answerFinancialQuestion } from "@/lib/ai/financial-qa";

const USER_ID = "user-aaaa-bbbb-cccc";

beforeEach(() => {
  jest.clearAllMocks();

  // Default AI response: valid classification JSON + a narration sentence.
  env.AI.run
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:      "top_spending_categories",
        categoryName: null,
        merchantHint: null,
        dateFrom:    "2026-04-29",
        dateTo:      "2026-05-29",
      }),
    })
    .mockResolvedValueOnce({ response: "Your top category was Dining at $320." });

  // Default DB response: two category rows.
  const stmt = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.all.mockResolvedValue({
    results: [
      { category_id: "cat-dining",  total_cents: 32000, txn_count: 14 },
      { category_id: "cat-grocery", total_cents: 18000, txn_count: 8  },
    ],
    success: true, meta: {},
  });
});

// ── happy path ────────────────────────────────────────────────────────────────

it("returns an answer on the happy path", async () => {
  const result = await answerFinancialQuestion("What are my top expenses?", USER_ID, env as never);
  expect(result).not.toBeNull();
  expect(result!.answer).toContain("Dining");
  expect(result!.intent).toBe("top_spending_categories");
});

it("calls DB_LEDGER.prepare for data queries", async () => {
  await answerFinancialQuestion("What are my top expenses?", USER_ID, env as never);
  // At least one prepare call on the ledger (the category query).
  expect(env.DB_LEDGER.prepare).toHaveBeenCalled();
});

// ── unknown intent ────────────────────────────────────────────────────────────

it("returns a canned message for unknown intent without hitting DB_LEDGER", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({ response: JSON.stringify({ intent: "unknown" }) });

  const result = await answerFinancialQuestion("Tell me a joke", USER_ID, env as never);
  expect(result).not.toBeNull();
  expect(result!.intent).toBe("unknown");
  expect(result!.answer).toMatch(/top expenses|dining|spending/i);
  // DB_LEDGER should NOT be queried for an unknown intent.
  expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
});

// ── AI failure ────────────────────────────────────────────────────────────────

// classify + narrate both have internal fallbacks, so an AI model error still
// yields a result (not null). null is reserved for truly unexpected crashes
// like a DB connection failure that bypasses all internal try/catches.
it("returns a fallback answer (not null) when the AI model throws", async () => {
  env.AI.run.mockReset().mockRejectedValue(new Error("model_unavailable"));

  const result = await answerFinancialQuestion("What are my top expenses?", USER_ID, env as never);
  expect(result).not.toBeNull();
  expect(result!.answer).toBeTruthy();
});

it("returns null when an unexpected error bypasses internal fallbacks (e.g. DB crash)", async () => {
  // Make getCategoriesForUser throw so the outer try/catch catches it.
  const { getCategoriesForUser } = jest.requireMock("@/lib/categories-cache") as { getCategoriesForUser: jest.Mock };
  getCategoriesForUser.mockRejectedValueOnce(new Error("D1_ERROR: connection_failed"));

  const result = await answerFinancialQuestion("What are my top expenses?", USER_ID, env as never);
  expect(result).toBeNull();
});

// ── spending_by_category ─────────────────────────────────────────────────────

it("passes category ID as a bind param for spending_by_category", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:       "spending_by_category",
        categoryName: "Dining",
        merchantHint: null,
        dateFrom:     "2026-05-01",
        dateTo:       "2026-05-29",
      }),
    })
    .mockResolvedValueOnce({ response: "You spent $320 on Dining this month." });

  await answerFinancialQuestion("How much did I spend on dining?", USER_ID, env as never);

  // The bind call should include the category id somewhere in its args.
  const allBindCalls = (env.DB_LEDGER._stmt.bind.mock.calls as unknown[][]).flat();
  expect(allBindCalls).toContain("cat-dining");
});

// ── income_vs_expenses ───────────────────────────────────────────────────────

it("runs a single aggregation query for income_vs_expenses", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:   "income_vs_expenses",
        dateFrom: "2026-05-01",
        dateTo:   "2026-05-29",
      }),
    })
    .mockResolvedValueOnce({ response: "You spent $1,200 and earned $2,500 — net positive." });

  env.DB_LEDGER._stmt.all.mockResolvedValue({
    results: [{ expense_cents: 120000, income_cents: 250000, txn_count: 40 }],
    success: true, meta: {},
  });

  const result = await answerFinancialQuestion("Am I spending more than I earn?", USER_ID, env as never);
  expect(result).not.toBeNull();
  expect(result!.intent).toBe("income_vs_expenses");
  expect(env.DB_LEDGER.prepare).toHaveBeenCalledTimes(1);
});

// ── period_comparison ────────────────────────────────────────────────────────

it("runs two parallel queries for period_comparison", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:          "period_comparison",
        dateFrom:        "2026-05-01",
        dateTo:          "2026-05-29",
        compareDateFrom: "2026-04-01",
        compareDateTo:   "2026-04-30",
      }),
    })
    .mockResolvedValueOnce({ response: "May was $200 higher than April." });

  env.DB_LEDGER._stmt.all.mockResolvedValue({
    results: [{ total_cents: 120000, txn_count: 30 }],
    success: true, meta: {},
  });

  const result = await answerFinancialQuestion("Compare this month to last month", USER_ID, env as never);
  expect(result!.intent).toBe("period_comparison");
  // Two separate prepare calls — one per period.
  expect(env.DB_LEDGER.prepare).toHaveBeenCalledTimes(2);
});

// ── merchant_total ────────────────────────────────────────────────────────────

it("uses LIKE bind param for merchant_total", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:       "merchant_total",
        merchantHint: "Amazon",
        dateFrom:     "2026-04-29",
        dateTo:       "2026-05-29",
      }),
    })
    .mockResolvedValueOnce({ response: "You spent $540 at Amazon over the last 30 days." });

  env.DB_LEDGER._stmt.all.mockResolvedValue({
    results: [{ merchant: "Amazon", total_cents: 54000, txn_count: 9 }],
    success: true, meta: {},
  });

  await answerFinancialQuestion("How much did I spend at Amazon?", USER_ID, env as never);

  const allBindCalls = (env.DB_LEDGER._stmt.bind.mock.calls as unknown[][]).flat();
  expect(allBindCalls).toContain("%AMAZON%");
});

it("returns empty rows (no DB call) for merchant_total when merchantHint is missing", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:       "merchant_total",
        merchantHint: null,
        dateFrom:     "2026-04-29",
        dateTo:       "2026-05-29",
      }),
    })
    .mockResolvedValueOnce({ response: "No transactions found for that period." });

  const result = await answerFinancialQuestion("How much at a store?", USER_ID, env as never);
  expect(result).not.toBeNull();
  // No DB_LEDGER prepare because merchantHint was null → early return [].
  expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
});

// ── top_merchants ─────────────────────────────────────────────────────────────

it("queries DB_LEDGER for top_merchants", async () => {
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:   "top_merchants",
        dateFrom: "2026-04-29",
        dateTo:   "2026-05-29",
      }),
    })
    .mockResolvedValueOnce({ response: "Your top store was Costco at $420." });

  env.DB_LEDGER._stmt.all.mockResolvedValue({
    results: [{ merchant: "Costco", total_cents: 42000, txn_count: 3 }],
    success: true, meta: {},
  });

  const result = await answerFinancialQuestion("Where do I shop most?", USER_ID, env as never);
  expect(result!.intent).toBe("top_merchants");
  expect(env.DB_LEDGER.prepare).toHaveBeenCalledTimes(1);
});

// ── empty results ─────────────────────────────────────────────────────────────

it("narrates gracefully when DB returns no rows", async () => {
  env.DB_LEDGER._stmt.all.mockResolvedValue({ results: [], success: true, meta: {} });
  env.AI.run
    .mockReset()
    .mockResolvedValueOnce({
      response: JSON.stringify({
        intent:   "top_spending_categories",
        dateFrom: "2026-05-01",
        dateTo:   "2026-05-01",
      }),
    })
    .mockResolvedValueOnce({ response: "No transactions found for that period." });

  const result = await answerFinancialQuestion("Spending on 2026-05-01?", USER_ID, env as never);
  expect(result).not.toBeNull();
  expect(result!.answer).toMatch(/no transactions/i);
});

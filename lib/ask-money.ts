/**
 * "Ask your money" — natural-language questions answered by deterministic SQL,
 * not a language model.
 *
 * The expensive, hard-to-cache part of an LLM Q&A is letting the model both
 * understand the question AND read the financial data. We split those: a cheap,
 * deterministic parser turns the question into a structured intent (metric +
 * timeframe + category), then a plain SQL aggregate computes the number, then a
 * template phrases the answer. Result: zero per-answer AI cost, instant,
 * private (no transaction data leaves the worker), and unit-testable.
 *
 * This module is the pure core: `parseQuestion`, `timeframeRange`, and
 * `formatAnswer`. The D1 aggregation lives in the /api/ask route, which feeds
 * the parsed intent into a scope-filtered query.
 */

export type AskMetric = "spend" | "income" | "top_category" | "budget_remaining";
export type AskTimeframe = "this_month" | "last_month" | "this_year" | "last_30d" | "this_week";

export interface AskIntent {
  metric:        AskMetric;
  timeframe:     AskTimeframe;
  /** Matched category NAME (caller resolves to ids), or null for "all spend". */
  categoryQuery: string | null;
  /** True when the question didn't look answerable — caller shows a hint. */
  understood:    boolean;
}

// A few everyday phrasings that don't literally match a category name.
const CATEGORY_ALIASES: Record<string, string[]> = {
  Restaurants: ["eating out", "dining", "restaurant", "takeout", "take out"],
  Groceries:   ["grocery", "food shopping", "supermarket"],
  Gas:         ["fuel", "petrol", "gasoline"],
  Coffee:      ["coffee", "cafe", "starbucks"],
  Shopping:    ["shopping", "amazon"],
  Streaming:   ["streaming", "netflix", "subscriptions"],
};

/**
 * Parse a free-text money question into a structured intent. Deterministic
 * keyword + category matching — no model. `categoryNames` are the user's own
 * category names so "spend on Groceries" resolves to their exact category.
 */
export function parseQuestion(question: string, categoryNames: string[]): AskIntent {
  const q = question.toLowerCase().trim();

  // ── metric ──
  let metric: AskMetric = "spend";
  let understood = false;
  if (/\b(make|made|earn|earned|income|paid|salary|deposit)\b/.test(q)) {
    metric = "income"; understood = true;
  } else if (/\b(left|remaining|budget left|under budget|over budget|remaining budget)\b/.test(q)) {
    metric = "budget_remaining"; understood = true;
  } else if (/\b(biggest|top|most|highest|largest)\b/.test(q)) {
    metric = "top_category"; understood = true;
  } else if (/\b(spend|spent|spending|cost|paid for|how much.*on)\b/.test(q)) {
    metric = "spend"; understood = true;
  }

  // ── timeframe ──
  let timeframe: AskTimeframe = "this_month";
  if (/\blast month\b/.test(q)) timeframe = "last_month";
  else if (/\b(this year|ytd|year to date)\b/.test(q)) timeframe = "this_year";
  else if (/\b(last 30|past 30|30 days|last thirty)\b/.test(q)) timeframe = "last_30d";
  else if (/\b(this week|last week)\b/.test(q)) timeframe = "this_week";
  else if (/\b(this month)\b/.test(q)) { timeframe = "this_month"; understood = true; }

  // ── category (longest literal match, then aliases) ──
  let categoryQuery: string | null = null;
  let bestLen = 0;
  for (const name of categoryNames) {
    const n = name.toLowerCase();
    if (n.length > bestLen && q.includes(n)) { categoryQuery = name; bestLen = n.length; }
  }
  if (!categoryQuery) {
    for (const [canonical, aliases] of Object.entries(CATEGORY_ALIASES)) {
      if (aliases.some((a) => q.includes(a)) && categoryNames.includes(canonical)) {
        categoryQuery = canonical;
        break;
      }
    }
  }
  if (categoryQuery && metric === "spend") understood = true;

  return { metric, timeframe, categoryQuery, understood };
}

export interface TimeframeRange {
  start: string; // YYYY-MM-DD inclusive
  end:   string; // YYYY-MM-DD inclusive
  label: string;
}

/** Concrete date bounds for a timeframe, anchored at `today` (UTC). */
export function timeframeRange(tf: AskTimeframe, today: Date = new Date()): TimeframeRange {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  switch (tf) {
    case "this_month":
      return { start: iso(new Date(Date.UTC(y, m, 1))), end: iso(new Date(Date.UTC(y, m + 1, 0))), label: "this month" };
    case "last_month":
      return { start: iso(new Date(Date.UTC(y, m - 1, 1))), end: iso(new Date(Date.UTC(y, m, 0))), label: "last month" };
    case "this_year":
      return { start: `${y}-01-01`, end: iso(today), label: "this year" };
    case "last_30d": {
      const start = new Date(today); start.setUTCDate(start.getUTCDate() - 29);
      return { start: iso(start), end: iso(today), label: "the last 30 days" };
    }
    case "this_week": {
      const dow = today.getUTCDay(); // 0=Sun
      const start = new Date(today); start.setUTCDate(start.getUTCDate() - dow);
      return { start: iso(start), end: iso(today), label: "this week" };
    }
  }
}

function money(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export interface AnswerInput {
  intent:    AskIntent;
  range:     TimeframeRange;
  /** The computed aggregate (spend/income/remaining), in cents. */
  valueCents?: number;
  /** For top_category: the winning category + its spend. */
  topCategory?: { name: string; cents: number } | null;
  txnCount?: number;
}

/** Template the natural-language answer from the computed result. */
export function formatAnswer(input: AnswerInput): string {
  const { intent, range } = input;
  const cat = intent.categoryQuery ? ` on ${intent.categoryQuery}` : "";

  switch (intent.metric) {
    case "income":
      return `You brought in ${money(input.valueCents ?? 0)} ${range.label}.`;
    case "budget_remaining": {
      const v = input.valueCents ?? 0;
      return v >= 0
        ? `You have ${money(v)} left in your budget ${range.label}.`
        : `You're ${money(-v)} over budget ${range.label}.`;
    }
    case "top_category":
      return input.topCategory
        ? `Your biggest category ${range.label} was ${input.topCategory.name} at ${money(input.topCategory.cents)}.`
        : `No spending found ${range.label}.`;
    case "spend":
    default: {
      const v = input.valueCents ?? 0;
      const count = input.txnCount ? ` across ${input.txnCount} ${input.txnCount === 1 ? "transaction" : "transactions"}` : "";
      return `You spent ${money(v)}${cat} ${range.label}${count}.`;
    }
  }
}

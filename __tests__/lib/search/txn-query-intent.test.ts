/**
 * Deterministic transaction-query intent parser — the always-on baseline of
 * the smart search pipeline AND the fallback for AI-opted-out users, so its
 * coverage here is the floor for what every user gets.
 */

import { parseTxnQueryDeterministic, parseTxnQueryAi, hasStructure } from "@/lib/search/txn-query-intent";
import { hitMatchesIntent, mergeLegs } from "@/lib/search/transactions-smart";
import type { TransactionSearchHit } from "@/lib/ai/embeddings";

// Fixed clock: Tuesday 2026-07-14.
const NOW = new Date(Date.UTC(2026, 6, 14));
const parse = (q: string) => parseTxnQueryDeterministic(q, NOW);

describe("parseTxnQueryDeterministic", () => {
  it("extracts amount + relative month + fuzzy remainder", () => {
    const i = parse("coffee over $20 last month");
    expect(i.amountMinCents).toBe(2000);
    expect(i.dateFrom).toBe("2026-06-01");
    expect(i.dateTo).toBe("2026-06-30");
    expect(i.semanticText).toBe("coffee");
    expect(i.merchantTokens).toEqual(["coffee"]);
  });

  it("parses named months (current year when past, previous year when future)", () => {
    const june = parse("groceries in june");
    expect(june.dateFrom).toBe("2026-06-01");
    expect(june.dateTo).toBe("2026-06-30");
    expect(june.semanticText).toBe("groceries");

    const december = parse("gifts in december");
    expect(december.dateFrom).toBe("2025-12-01");
    expect(december.dateTo).toBe("2025-12-31");
  });

  it("parses explicit month + year and bare years", () => {
    const i = parse("dining march 2025");
    expect(i.dateFrom).toBe("2025-03-01");
    expect(i.dateTo).toBe("2025-03-31");

    const y = parse("what did we spend in 2025");
    expect(y.dateFrom).toBe("2025-01-01");
    expect(y.dateTo).toBe("2025-12-31");
    expect(y.direction).toBe("spend");
  });

  it("parses between/under/around amounts", () => {
    const between = parse("between $10 and $50");
    expect(between.amountMinCents).toBe(1000);
    expect(between.amountMaxCents).toBe(5000);

    const under = parse("subscriptions under 15 dollars");
    expect(under.amountMaxCents).toBe(1500);
    expect(under.semanticText).toBe("subscriptions");

    const around = parse("around $100");
    expect(around.amountMinCents).toBe(8000);
    expect(around.amountMaxCents).toBe(12000);
  });

  it("treats a bare $-amount as a tight approximate band", () => {
    const i = parse("$40 at target");
    expect(i.amountMinCents).toBe(3960);
    expect(i.amountMaxCents).toBe(4040);
    expect(i.merchantTokens).toContain("target");
  });

  it("detects direction words", () => {
    expect(parse("amazon refunds this year").direction).toBe("income");
    expect(parse("what we paid netflix").direction).toBe("spend");
    const refunds = parse("amazon refunds this year");
    expect(refunds.dateFrom).toBe("2026-01-01");
    expect(refunds.dateTo).toBe("2026-07-14");
    expect(refunds.merchantTokens).toContain("amazon");
  });

  it("parses rolling windows", () => {
    const i = parse("gas last 30 days");
    expect(i.dateFrom).toBe("2026-06-14");
    expect(i.dateTo).toBe("2026-07-14");
    expect(i.semanticText).toBe("gas");
  });

  it("pure fuzzy query has no structure and keeps the text", () => {
    const i = parse("eating out");
    expect(hasStructure(i)).toBe(false);
    expect(i.semanticText).toBe("eating out");
  });

  it("never mistakes an amount comparison for a year", () => {
    const i = parse("over $2025");
    expect(i.amountMinCents).toBe(202500);
    expect(i.dateFrom).toBeNull();
  });
});

describe("hitMatchesIntent", () => {
  const intent = {
    ...parse("over $20 last month"),
  };
  const hit = (amount: number, date: string) => ({ amount, date });

  it("enforces date and amount bounds on semantic hits", () => {
    expect(hitMatchesIntent(hit(25, "2026-06-15"), intent)).toBe(true);
    expect(hitMatchesIntent(hit(6.4, "2026-06-15"), intent)).toBe(false); // too small
    expect(hitMatchesIntent(hit(25, "2026-03-02"), intent)).toBe(false);  // out of range
  });

  it("enforces direction via the Plaid sign convention", () => {
    const income = parse("refunds");
    expect(hitMatchesIntent(hit(-12, "2026-07-01"), income)).toBe(true);
    expect(hitMatchesIntent(hit(12, "2026-07-01"), income)).toBe(false);
  });
});

describe("mergeLegs", () => {
  const h = (id: string, score = 0.7): TransactionSearchHit => ({
    transactionId: id, score, merchant: "m", category: "c",
    amount: 10, date: "2026-07-01", budgetMethod: null, bucketOrCategory: null,
  });

  it("keeps semantic order first, appends exact extras, tags overlaps as both", () => {
    const merged = mergeLegs([h("a"), h("b")], [h("b"), h("c")], 10);
    expect(merged.map((x) => [x.transactionId, x.source])).toEqual([
      ["a", "semantic"], ["b", "both"], ["c", "exact"],
    ]);
  });

  it("respects the limit", () => {
    const merged = mergeLegs([h("a"), h("b")], [h("c")], 2);
    expect(merged).toHaveLength(2);
  });
});

describe("parseTxnQueryAi", () => {
  const det = parse("coffee");
  const envWith = (response: unknown) => ({
    AI: { run: async () => ({ response }) },
  });

  it("parses a string response with surrounding prose", async () => {
    const i = await parseTxnQueryAi(
      envWith('Here you go: {"semantic_text":"coffee","date_from":"2026-06-01","date_to":"2026-06-30","amount_min":20,"amount_max":null,"direction":"spend"}'),
      "coffee over $20 last month", NOW, det,
    );
    expect(i.source).toBe("ai");
    expect(i.amountMinCents).toBe(2000);
    expect(i.dateFrom).toBe("2026-06-01");
    expect(i.semanticText).toBe("coffee");
  });

  it("parses a pre-parsed OBJECT response (the 2026-07-15 ai_intent_failed regression)", async () => {
    const i = await parseTxnQueryAi(
      envWith({ semantic_text: "gym", date_from: null, date_to: null, amount_min: null, amount_max: null, direction: "spend" }),
      "that thing we keep paying for at the gym", NOW, det,
    );
    expect(i.source).toBe("ai");
    expect(i.semanticText).toBe("gym");
    expect(i.direction).toBe("spend");
  });

  it("falls back to deterministic on garbage, schema mismatch, or empty answers", async () => {
    expect(await parseTxnQueryAi(envWith("no json here"), "coffee", NOW, det)).toBe(det);
    expect(await parseTxnQueryAi(envWith('{"direction":"sideways"}'), "coffee", NOW, det)).toBe(det);
    expect(await parseTxnQueryAi(envWith(42), "coffee", NOW, det)).toBe(det);
    expect(await parseTxnQueryAi(envWith(null), "coffee", NOW, det)).toBe(det);
    expect(await parseTxnQueryAi({}, "coffee", NOW, det)).toBe(det);
  });

  it("falls back when the model throws instead of rejecting the whole search", async () => {
    const env = { AI: { run: async () => { throw new Error("model down"); } } };
    expect(await parseTxnQueryAi(env, "coffee", NOW, det)).toBe(det);
  });
});

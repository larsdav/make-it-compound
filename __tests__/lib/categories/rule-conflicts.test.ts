/**
 * Tests for the rules-page conflict analyzer.
 *
 * The analyzer must mirror matchRule's precedence so the warnings it shows
 * match what actually happens at categorization time:
 *   - payment-network wildcards never fire (matchRule Pass 4 skips wires)
 *   - rules colliding on the same merchant + amount are ambiguous
 */
import { analyzeRules, type AnalyzableRule } from "@/lib/categories/rule-conflicts";

let seq = 0;
function rule(partial: Partial<AnalyzableRule> & Pick<AnalyzableRule, "pattern" | "categoryId">): AnalyzableRule {
  seq += 1;
  return {
    id: `r${seq}`,
    matchType: "contains",
    amountCents: null,
    categoryName: partial.categoryId,
    entityId: null,
    createdAt: `2026-01-01T00:00:0${seq}Z`,
    ...partial,
  };
}

/** Find the analyzed rule by id across groups + smart rules. */
function find(analysis: ReturnType<typeof analyzeRules>, id: string) {
  for (const g of analysis.groups) {
    const r = g.rules.find((x) => x.id === id);
    if (r) return r;
  }
  const s = analysis.smartRules.find((x) => x.id === id);
  if (!s) throw new Error(`rule ${id} not found in analysis`);
  return s;
}

describe("analyzeRules — payment-network wildcards", () => {
  it("flags two any-amount Venmo rules as never-matching (the reported bug)", () => {
    const groceries = rule({ pattern: "Venmo", categoryId: "groceries" });
    const daycare = rule({ pattern: "VENMO", categoryId: "daycare" });
    const analysis = analyzeRules([groceries, daycare]);

    // Both normalize to VENMO → one group.
    expect(analysis.groups).toHaveLength(1);
    expect(analysis.groups[0]!.paymentNetwork).toBe(true);

    for (const id of [groceries.id, daycare.id]) {
      const r = find(analysis, id)!;
      expect(r.fires).toBe(false);
      expect(r.issues.some((i) => i.code === "never_matches")).toBe(true);
    }
    expect(analysis.errorCount).toBe(2);
  });

  it("does NOT flag a Venmo rule bound to a specific amount", () => {
    const r = rule({ pattern: "Venmo", categoryId: "daycare", amountCents: 32500 });
    const analysis = analyzeRules([r]);
    const a = find(analysis, r.id)!;
    expect(a.fires).toBe(true);
    expect(a.issues).toHaveLength(0);
  });

  it("two amount-bound Venmo rules at different amounts coexist cleanly", () => {
    const daycare = rule({ pattern: "Venmo", categoryId: "daycare", amountCents: 32500 });
    const gift = rule({ pattern: "Venmo", categoryId: "gifts", amountCents: 5000 });
    const analysis = analyzeRules([daycare, gift]);
    expect(analysis.errorCount).toBe(0);
    expect(analysis.warningCount).toBe(0);
    expect(find(analysis, daycare.id)!.issues).toHaveLength(0);
    expect(find(analysis, gift.id)!.issues).toHaveLength(0);
  });

  it("flags two Venmo rules at the SAME amount with different categories as a conflict", () => {
    const a = rule({ pattern: "Venmo", categoryId: "daycare", amountCents: 32500 });
    const b = rule({ pattern: "Venmo", categoryId: "rent", amountCents: 32500 });
    const analysis = analyzeRules([a, b]);
    expect(analysis.warningCount).toBe(2);
    expect(find(analysis, a.id)!.issues.some((i) => i.code === "conflict")).toBe(true);
    expect(find(analysis, b.id)!.issues.some((i) => i.code === "conflict")).toBe(true);
  });
});

describe("analyzeRules — ordinary merchants", () => {
  it("a single Walmart wildcard rule fires with no issues", () => {
    const r = rule({ pattern: "Walmart", categoryId: "groceries" });
    const analysis = analyzeRules([r]);
    const a = find(analysis, r.id)!;
    expect(a.fires).toBe(true);
    expect(a.paymentNetwork).toBe(false);
    expect(a.issues).toHaveLength(0);
  });

  it("flags two wildcard rules for the same merchant with different categories", () => {
    const a = rule({ pattern: "Amazon", categoryId: "shopping" });
    const b = rule({ pattern: "amazon", categoryId: "household" });
    const analysis = analyzeRules([a, b]);
    // Both normalize to AMAZON.
    expect(analysis.groups).toHaveLength(1);
    expect(analysis.warningCount).toBe(2);
    expect(find(analysis, a.id)!.issues.some((i) => i.code === "conflict")).toBe(true);
  });

  it("flags exact duplicates as info, keeping the earliest", () => {
    const first = rule({ pattern: "Costco", categoryId: "groceries", createdAt: "2026-01-01T00:00:00Z" });
    const second = rule({ pattern: "Costco", categoryId: "groceries", createdAt: "2026-02-01T00:00:00Z" });
    const analysis = analyzeRules([first, second]);
    expect(analysis.errorCount).toBe(0);
    expect(analysis.warningCount).toBe(0);
    expect(find(analysis, first.id)!.issues).toHaveLength(0);
    expect(find(analysis, second.id)!.issues.some((i) => i.code === "duplicate")).toBe(true);
  });
});

describe("analyzeRules — unusable patterns", () => {
  it("flags a too-short pattern as never matching", () => {
    const r = rule({ pattern: " a ", categoryId: "misc" });
    const analysis = analyzeRules([r]);
    const a = find(analysis, r.id)!;
    expect(a.fires).toBe(false);
    expect(a.issues.some((i) => i.code === "unusable_pattern")).toBe(true);
  });
});

describe("analyzeRules — entity-keyed (smart) rules", () => {
  it("segregates entity rules and does not run pattern-conflict math on them", () => {
    const smart = rule({ pattern: "Netflix", categoryId: "streaming", entityId: "ent_netflix" });
    const analysis = analyzeRules([smart]);
    expect(analysis.smartRules).toHaveLength(1);
    expect(analysis.groups).toHaveLength(0);
    expect(analysis.smartRules[0]!.smart).toBe(true);
    expect(analysis.smartRules[0]!.issues).toHaveLength(0);
  });
});

describe("analyzeRules — ordering", () => {
  it("sorts groups with errors first, then warnings, then clean", () => {
    const clean = rule({ pattern: "Spotify", categoryId: "streaming" });
    const errored = rule({ pattern: "Venmo", categoryId: "daycare" }); // wildcard wire → error
    const analysis = analyzeRules([clean, errored]);
    expect(analysis.groups[0]!.hasError).toBe(true);
    expect(analysis.groups[analysis.groups.length - 1]!.hasError).toBe(false);
  });
});

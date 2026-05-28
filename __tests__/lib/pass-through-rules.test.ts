/**
 * Tests for the payment-network rule guard (migration 0019, narrowed
 * by migration 0045). Covers:
 *   - isKnownVariableSpend still classifies payment apps + retailers
 *     together (its consumer is recurring-detection)
 *   - isPaymentNetwork separates the wire-transfer set
 *   - amount-bound rule lookup hits exact-amount matches first
 *   - amount-bound rule lookup SKIPS merchant-wide rules for PAYMENT
 *     NETWORKS only — so a legacy `(VENMO → Daycare)` row can't
 *     blanket-tag unrelated Venmo charges
 *   - retailers + ordinary merchants DO match merchant-wide rules
 *     (the "Apply to all Walmart = Groceries" path)
 *
 * Mirror of the production matcher's gate in lib/categories/match-rule.ts.
 */
import { isKnownVariableSpend, isPaymentNetwork } from "@/lib/merchants/variable-spend";

interface Rule {
  pattern:     string;        // normalized merchant key
  matchType:   string;
  category:    string;
  amountCents: number | null; // null = matches any amount
}

function matchRule(merchant: string, amountCents: number, rules: Rule[]): string | null {
  const m = merchant; // already normalized in test inputs
  if (!m) return null;
  const isWire = isPaymentNetwork(m);

  // Pass 1 — exact-amount match
  for (const r of rules) {
    if (r.amountCents !== amountCents) continue;
    if (r.matchType === "exact"       && m === r.pattern)        return r.category;
    if (r.matchType === "starts_with" && m.startsWith(r.pattern)) return r.category;
    if (r.matchType === "contains"    && m.includes(r.pattern))   return r.category;
  }
  // Pass 2 — merchant-wide rule (amount=null). SKIPPED for payment networks.
  if (isWire) return null;
  for (const r of rules) {
    if (r.amountCents !== null) continue;
    if (r.matchType === "exact"       && m === r.pattern)        return r.category;
    if (r.matchType === "starts_with" && m.startsWith(r.pattern)) return r.category;
    if (r.matchType === "contains"    && m.includes(r.pattern))   return r.category;
  }
  return null;
}

describe("pass-through merchant rule matching (migration 0019)", () => {
  it("VENMO with matching $325 rule hits Daycare", () => {
    const rules: Rule[] = [
      { pattern: "VENMO", matchType: "contains", category: "Childcare", amountCents: 32500 },
    ];
    expect(matchRule("VENMO", 32500, rules)).toBe("Childcare");
  });

  it("VENMO with no matching amount does NOT hit a $325 rule", () => {
    const rules: Rule[] = [
      { pattern: "VENMO", matchType: "contains", category: "Childcare", amountCents: 32500 },
    ];
    expect(matchRule("VENMO", 4200, rules)).toBeNull();
  });

  it("VENMO with TWO different amount rules picks the right one", () => {
    const rules: Rule[] = [
      { pattern: "VENMO", matchType: "contains", category: "Childcare", amountCents: 32500 },
      { pattern: "VENMO", matchType: "contains", category: "Rent",      amountCents: 120000 },
    ];
    expect(matchRule("VENMO", 32500,  rules)).toBe("Childcare");
    expect(matchRule("VENMO", 120000, rules)).toBe("Rent");
    expect(matchRule("VENMO", 999,    rules)).toBeNull();
  });

  it("VENMO with a LEGACY merchant-wide rule (amount=null) is IGNORED — the protective fix", () => {
    // This is the bug the migration prevents: a pre-0019 rule with
    // amount=null for VENMO would blanket-tag every Venmo charge. Now
    // pass-through merchants skip the merchant-wide pass entirely.
    const rules: Rule[] = [
      { pattern: "VENMO", matchType: "contains", category: "Childcare", amountCents: null },
    ];
    expect(matchRule("VENMO", 4200, rules)).toBeNull();
    expect(matchRule("VENMO", 32500, rules)).toBeNull();
  });

  it("NETFLIX with a merchant-wide rule still matches (non-pass-through unaffected)", () => {
    const rules: Rule[] = [
      { pattern: "NETFLIX", matchType: "contains", category: "Streaming", amountCents: null },
    ];
    expect(matchRule("NETFLIX", 1599, rules)).toBe("Streaming");
    expect(matchRule("NETFLIX", 999,  rules)).toBe("Streaming");
  });

  it("NETFLIX with both merchant-wide AND amount-specific prefers the exact-amount rule", () => {
    const rules: Rule[] = [
      { pattern: "NETFLIX", matchType: "contains", category: "Streaming", amountCents: null },
      { pattern: "NETFLIX", matchType: "contains", category: "Family Plan", amountCents: 1999 },
    ];
    expect(matchRule("NETFLIX", 1999, rules)).toBe("Family Plan");
    expect(matchRule("NETFLIX", 999,  rules)).toBe("Streaming");
  });

  it("retailer Amazon DOES match a merchant-wide rule (post-0045 behavior)", () => {
    // Retailers are no longer treated as wires — a single merchant-wide
    // rule is what users mean when they hit "Apply to all".
    const rules: Rule[] = [
      { pattern: "AMAZON", matchType: "contains", category: "Shopping", amountCents: null },
    ];
    expect(matchRule("AMAZON", 5099, rules)).toBe("Shopping");
  });

  it.each([
    ["VENMO", true],
    ["ZELLE", true],
    ["CASH APP", true],
    ["PAYPAL", true],
    ["APPLE CASH", true],
    ["AMAZON", true],
    ["WALMART", true],
    ["TARGET", true],
    ["COSTCO", true],
    ["NETFLIX", false],
    ["SPOTIFY", false],
    ["RANDOM CAFE", false],
  ])("isKnownVariableSpend(%s) === %s", (key, expected) => {
    expect(isKnownVariableSpend(key)).toBe(expected);
  });

  it.each([
    ["VENMO", true],
    ["ZELLE", true],
    ["CASH APP", true],
    ["PAYPAL", true],
    ["APPLE CASH", true],
    // Retailers are NOT payment networks — they get merchant-wide rules.
    ["AMAZON", false],
    ["WALMART", false],
    ["TARGET", false],
    ["COSTCO", false],
    ["NETFLIX", false],
    ["RANDOM CAFE", false],
    ["", false],
  ])("isPaymentNetwork(%s) === %s", (key, expected) => {
    expect(isPaymentNetwork(key)).toBe(expected);
  });
});

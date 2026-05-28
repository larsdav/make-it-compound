/**
 * Tests for the shared rule matcher.
 *
 * Covers BOTH categorization paths (Plaid sync + the manual "Apply rules"
 * server action) since both now call into `matchRule` from
 * `lib/categories/match-rule`. The legacy pass-through-rules.test.ts file
 * reproduces a copy of the logic in test scope; this file exercises the
 * real exported function so any future drift is caught.
 *
 * Four-pass precedence under test:
 *   1. (entity_id, counterparty_entity_id) pair
 *   2. entity_id alone (rule has no counterparty constraint)
 *   3. pattern + exact amount (migration 0019 legacy)
 *   4. pattern wide (amount=null), skipped for pass-through merchants
 */
import { matchRule, type CategoryRule, type MatchInput } from "@/lib/categories/match-rule";

function rule(partial: Partial<CategoryRule> & Pick<CategoryRule, "categoryId" | "categoryName">): CategoryRule {
  return {
    pattern:              "",
    matchType:            "contains",
    amountCents:          null,
    entityId:             null,
    counterpartyEntityId: null,
    createdAt:            null,
    ...partial,
  };
}

function input(partial: Partial<MatchInput>): MatchInput {
  return {
    rawMerchant:          "",
    amountCents:          0,
    entityId:             null,
    counterpartyEntityId: null,
    ...partial,
  };
}

describe("matchRule — pass 1: entity + counterparty pair", () => {
  it("matches when both entity and counterparty agree", () => {
    const rules = [
      rule({ entityId: "ent_venmo", counterpartyEntityId: "ent_daycare", categoryId: "cat-1", categoryName: "Childcare" }),
    ];
    expect(
      matchRule(input({ entityId: "ent_venmo", counterpartyEntityId: "ent_daycare", amountCents: 32500 }), rules)?.categoryName,
    ).toBe("Childcare");
  });

  it("does NOT match when counterparty differs", () => {
    const rules = [
      rule({ entityId: "ent_venmo", counterpartyEntityId: "ent_daycare", categoryId: "cat-1", categoryName: "Childcare" }),
    ];
    expect(
      matchRule(input({ entityId: "ent_venmo", counterpartyEntityId: "ent_friend", amountCents: 4200 }), rules),
    ).toBeNull();
  });

  it("does NOT match a paired rule when input has no counterparty", () => {
    const rules = [
      rule({ entityId: "ent_venmo", counterpartyEntityId: "ent_daycare", categoryId: "cat-1", categoryName: "Childcare" }),
    ];
    expect(
      matchRule(input({ entityId: "ent_venmo", counterpartyEntityId: null, amountCents: 32500 }), rules),
    ).toBeNull();
  });
});

describe("matchRule — pass 2: entity-only", () => {
  it("matches when rule has entity_id and null counterparty", () => {
    const rules = [
      rule({ entityId: "ent_netflix", counterpartyEntityId: null, categoryId: "cat-stream", categoryName: "Streaming" }),
    ];
    expect(
      matchRule(input({ entityId: "ent_netflix", amountCents: 1599 }), rules)?.categoryName,
    ).toBe("Streaming");
  });

  it("prefers the paired rule over the entity-only rule when both could fit", () => {
    const rules = [
      // Entity-only rule
      rule({ entityId: "ent_venmo", counterpartyEntityId: null, categoryId: "cat-fallback", categoryName: "Other" }),
      // More specific paired rule
      rule({ entityId: "ent_venmo", counterpartyEntityId: "ent_daycare", categoryId: "cat-childcare", categoryName: "Childcare" }),
    ];
    expect(
      matchRule(input({ entityId: "ent_venmo", counterpartyEntityId: "ent_daycare", amountCents: 32500 }), rules)?.categoryName,
    ).toBe("Childcare");
  });
});

describe("matchRule — pass 3: pattern + exact amount (legacy 0019)", () => {
  it("matches when pattern + amount agree and input has no entity_id", () => {
    const rules = [
      rule({ pattern: "VENMO", amountCents: 32500, categoryId: "cat-1", categoryName: "Childcare" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "VENMO PAYMENT", amountCents: 32500 }), rules)?.categoryName,
    ).toBe("Childcare");
  });

  it("does NOT match when amount differs", () => {
    const rules = [
      rule({ pattern: "VENMO", amountCents: 32500, categoryId: "cat-1", categoryName: "Childcare" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "VENMO PAYMENT", amountCents: 4200 }), rules),
    ).toBeNull();
  });

  it("matches NEGATIVE-amount pass-through (refund regression)", () => {
    // The original Amazon-refund-flips-to-income bug: a rule with
    // amount=-648 must match a -648-cent transaction. Pattern aligned to
    // what normalizeMerchant produces from "AMZN MKTP US*..." inputs.
    const rules = [
      rule({ pattern: "AMZN MKTP US", amountCents: -648, categoryId: "cat-shop", categoryName: "Shopping" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "AMZN MKTP US*1A2B3", amountCents: -648 }), rules)?.categoryName,
    ).toBe("Shopping");
  });
});

describe("matchRule — pass 4: pattern wide", () => {
  it("matches a normal merchant with a merchant-wide rule (amount=null)", () => {
    const rules = [
      rule({ pattern: "NETFLIX", amountCents: null, categoryId: "cat-stream", categoryName: "Streaming" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "NETFLIX SUBSCRIPTION", amountCents: 1599 }), rules)?.categoryName,
    ).toBe("Streaming");
  });

  it("does NOT match a payment-network merchant via merchant-wide rule (the migration-0019 guard, narrowed by 0045)", () => {
    const rules = [
      rule({ pattern: "VENMO", amountCents: null, categoryId: "cat-stale", categoryName: "Daycare" }),
    ];
    // Merchant must normalize to exactly "VENMO" so isPaymentNetwork
    // returns true (exact-set lookup, not substring). The wire guard
    // then blocks pass 4.
    expect(
      matchRule(input({ rawMerchant: "VENMO", amountCents: 4200 }), rules),
    ).toBeNull();
  });

  it("DOES match a retailer via merchant-wide rule (post-0045: retailers are not wires)", () => {
    const rules = [
      rule({ pattern: "WALMART", amountCents: null, categoryId: "cat-groc", categoryName: "Groceries" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "WALMART", amountCents: 4213 }), rules)?.categoryName,
    ).toBe("Groceries");
  });
});

describe("matchRule — precedence between entity- and pattern-keyed rules", () => {
  it("entity-keyed rule WINS over a competing pattern-keyed rule", () => {
    const rules = [
      // Pattern rule for AMAZON → Shopping
      rule({ pattern: "AMAZON", amountCents: null, categoryId: "cat-shop", categoryName: "Shopping" }),
      // Entity rule for the AMAZON entity → Marketplace (more specific)
      rule({ entityId: "ent_amazon", categoryId: "cat-mkt", categoryName: "Marketplace" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "AMZN MKTP", entityId: "ent_amazon", amountCents: 1099 }), rules)?.categoryName,
    ).toBe("Marketplace");
  });

  it("falls back to pattern matching when entity_id is null (pre-Enrich row)", () => {
    // Pattern must align with normalized form. "AMZN MKTP" is already a
    // listed pass-through variant, so pattern + amount must agree.
    const rules = [
      rule({ pattern: "AMZN MKTP", amountCents: 1099, categoryId: "cat-shop", categoryName: "Shopping" }),
      rule({ entityId: "ent_amazon", categoryId: "cat-mkt", categoryName: "Marketplace" }),
    ];
    expect(
      matchRule(input({ rawMerchant: "AMZN MKTP", entityId: null, amountCents: 1099 }), rules)?.categoryName,
    ).toBe("Shopping");
  });
});

describe("matchRule — empty / no-match edge cases", () => {
  it("returns null for empty merchant + no entity", () => {
    expect(matchRule(input({ rawMerchant: "" }), []) ).toBeNull();
  });
  it("returns null for unknown entity that has no rule", () => {
    const rules = [rule({ entityId: "ent_other", categoryId: "x", categoryName: "X" })];
    expect(matchRule(input({ entityId: "ent_unknown", rawMerchant: "WHATEVER" }), rules)).toBeNull();
  });
});

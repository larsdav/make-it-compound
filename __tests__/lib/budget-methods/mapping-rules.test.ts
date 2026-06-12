/**
 * Tests for the generic merchant-rule matcher as used by the budget-method
 * mapping rules (migration 0097). The 4-pass semantics themselves are
 * exhaustively covered by __tests__/lib/categories/match-rule.test.ts (the
 * category-typed wrapper delegates to the same implementation); this file
 * pins the GENERIC contract: any rule shape carrying the MerchantRuleKey
 * fields participates and the matched rule comes back with its own payload
 * (target_id) intact.
 */
import { matchMerchantRule, type MerchantRuleKey, type MatchInput } from "@/lib/categories/match-rule";
import type { MethodMappingRule } from "@/lib/budget-methods/mapping-rules";

function rule(partial: Partial<MethodMappingRule> & Pick<MethodMappingRule, "id" | "targetId">): MethodMappingRule {
  return {
    pattern:              "",
    matchType:            "contains",
    amountCents:          null,
    entityId:             null,
    counterpartyEntityId: null,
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

describe("matchMerchantRule with method-mapping rules", () => {
  it("returns the matched rule with its targetId payload", () => {
    const rules = [rule({ id: "r1", pattern: "NETFLIX", targetId: "env-streaming" })];
    const hit = matchMerchantRule(input({ rawMerchant: "NETFLIX.COM", amountCents: 1599 }), rules);
    expect(hit?.targetId).toBe("env-streaming");
  });

  it("entity-keyed rule wins over a pattern rule for the same merchant", () => {
    const rules = [
      rule({ id: "r-pattern", pattern: "NETFLIX", targetId: "env-old" }),
      rule({ id: "r-entity", entityId: "ent_netflix", targetId: "env-new" }),
    ];
    const hit = matchMerchantRule(
      input({ rawMerchant: "NETFLIX.COM", entityId: "ent_netflix", amountCents: 1599 }),
      rules,
    );
    expect(hit?.targetId).toBe("env-new");
  });

  it("payment-network rule binds to the exact amount (no merchant-wide blanket)", () => {
    // A wire rule is written amount-bound; a different Venmo amount must NOT
    // match it, and pattern-wide pass 4 is skipped for payment networks.
    const rules = [rule({ id: "r-venmo", pattern: "VENMO", amountCents: 32500, targetId: "zb-rent" })];
    expect(
      matchMerchantRule(input({ rawMerchant: "VENMO PAYMENT", amountCents: 32500 }), rules)?.targetId,
    ).toBe("zb-rent");
    expect(
      matchMerchantRule(input({ rawMerchant: "VENMO PAYMENT", amountCents: 4200 }), rules),
    ).toBeNull();
  });

  it("returns null when nothing matches (falls through to the AI pass)", () => {
    const rules = [rule({ id: "r1", pattern: "COSTCO", targetId: "env-groceries" })];
    expect(matchMerchantRule(input({ rawMerchant: "TRADER JOES", amountCents: 5000 }), rules)).toBeNull();
  });
});

describe("dead-target filtering contract (applyMappingRules drops non-live targets)", () => {
  // applyMappingRules itself is a DB seam; the filtering it applies is the
  // one-liner `validTargetIds.has(hit.targetId)` — pin the semantics here so
  // the contract is documented in test form.
  it("a matched rule whose target is not live is a non-match", () => {
    const rules = [rule({ id: "r1", pattern: "NETFLIX", targetId: "env-deleted" })];
    const hit = matchMerchantRule(input({ rawMerchant: "NETFLIX.COM", amountCents: 1599 }), rules);
    const validTargetIds = new Set(["env-live"]);
    expect(hit).not.toBeNull();
    expect(validTargetIds.has(hit!.targetId)).toBe(false);
  });
});

// Type-level pin: MethodMappingRule must keep satisfying MerchantRuleKey.
const _typeCheck: MerchantRuleKey = rule({ id: "x", targetId: "y" });
void _typeCheck;

import { DEFAULT_CATEGORIES } from "@/lib/onboarding/default-categories";

/**
 * Guard against the migration-0060 regression: a category that represents
 * moving money toward saving/investing MUST be kind='transfer', or the
 * savings-rate + cash-flow aggregates (which only exclude kind='transfer')
 * will count the contribution as SPENDING and suppress the user's savings rate.
 *
 * flow_role is the orthogonal reporting tag; it never substitutes for the
 * kind='transfer' requirement — both must be set together on a wealth-building
 * default. This test fails loudly if a future seed sets flow_role without it.
 */
describe("default categories — flow_role / kind contract", () => {
  test("every saving/investing default is also kind='transfer'", () => {
    for (const c of DEFAULT_CATEGORIES) {
      if (c.flow_role === "saving" || c.flow_role === "investing") {
        expect(c.kind).toBe("transfer");
      }
    }
  });

  test("ships at least one saving and one investing default", () => {
    const roles = DEFAULT_CATEGORIES.map((c) => c.flow_role);
    expect(roles).toContain("saving");
    expect(roles).toContain("investing");
  });

  test("no wealth-building default is marked is_income", () => {
    for (const c of DEFAULT_CATEGORIES) {
      if (c.flow_role) expect(c.is_income).toBe(false);
    }
  });
});

import { FLOW_ROLES, WEALTH_BUILDING_ROLES, isFlowRole } from "@/lib/categories/flow-role";

describe("flow-role", () => {
  test("FLOW_ROLES contains the three expected values", () => {
    expect([...FLOW_ROLES]).toEqual(["saving", "investing", "debt_paydown"]);
  });

  test("WEALTH_BUILDING_ROLES is saving + investing (debt_paydown excluded)", () => {
    expect([...WEALTH_BUILDING_ROLES]).toEqual(["saving", "investing"]);
    expect(WEALTH_BUILDING_ROLES).not.toContain("debt_paydown");
  });

  test("isFlowRole accepts valid values", () => {
    for (const r of FLOW_ROLES) expect(isFlowRole(r)).toBe(true);
  });

  test("isFlowRole rejects null, unknown strings, and non-strings", () => {
    expect(isFlowRole(null)).toBe(false);
    expect(isFlowRole(undefined)).toBe(false);
    expect(isFlowRole("expense")).toBe(false);   // a `kind`, not a flow_role
    expect(isFlowRole("transfer")).toBe(false);
    expect(isFlowRole("")).toBe(false);
    expect(isFlowRole(42)).toBe(false);
  });
});

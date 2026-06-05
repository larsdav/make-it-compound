import { resolveDebtBalanceCents } from "@/lib/debts";

describe("resolveDebtBalanceCents", () => {
  describe("account-linked debt", () => {
    it("uses the live account balance when both accountId and accountBalanceCents are present", () => {
      expect(resolveDebtBalanceCents({ accountId: "acct-1", accountBalanceCents: 45000, balanceCents: 99999 })).toBe(45000);
    });

    it("takes abs() so a provider-signed negative balance still returns a positive owed amount", () => {
      expect(resolveDebtBalanceCents({ accountId: "acct-1", accountBalanceCents: -38000, balanceCents: 0 })).toBe(38000);
    });

    it("floors at 0 — an over-paid card (negative balance, meaning credit) is not negative owed", () => {
      expect(resolveDebtBalanceCents({ accountId: "acct-1", accountBalanceCents: 0, balanceCents: 5000 })).toBe(0);
    });

    it("falls back to balanceCents when accountBalanceCents is null even though accountId is set", () => {
      expect(resolveDebtBalanceCents({ accountId: "acct-1", accountBalanceCents: null, balanceCents: 12000 })).toBe(12000);
    });
  });

  describe("manual (no linked account)", () => {
    it("returns the stored balanceCents when accountId is null", () => {
      expect(resolveDebtBalanceCents({ accountId: null, accountBalanceCents: null, balanceCents: 75000 })).toBe(75000);
    });

    it("returns the stored balanceCents when accountId is null even if accountBalanceCents is somehow provided", () => {
      expect(resolveDebtBalanceCents({ accountId: null, accountBalanceCents: 1000, balanceCents: 75000 })).toBe(75000);
    });

    it("returns 0 when the debt has been fully paid off and balance is 0", () => {
      expect(resolveDebtBalanceCents({ accountId: null, accountBalanceCents: null, balanceCents: 0 })).toBe(0);
    });
  });
});

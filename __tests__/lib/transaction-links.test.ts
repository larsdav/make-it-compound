import { matchLink, resolveLinkAmount, type TransactionLink } from "@/lib/transaction-links";

function link(over: Partial<TransactionLink>): TransactionLink {
  return {
    id: "l1",
    patternNormalized: "ROCKET MORTGAGE",
    entityId: null,
    targetKind: "debt",
    targetId: "debt1",
    applyMode: "full",
    fixedAmountCents: null,
    ...over,
  };
}

describe("matchLink", () => {
  test("entity match wins and beats pattern", () => {
    const links = [
      link({ id: "byPattern", patternNormalized: "ROCKET" }),
      link({ id: "byEntity", entityId: "ent_123", patternNormalized: "ZZZ" }),
    ];
    const r = matchLink({ rawMerchant: "ROCKET MORTGAGE PMT", entityId: "ent_123" }, links);
    expect(r?.id).toBe("byEntity");
  });

  test("falls back to normalized pattern (contains)", () => {
    const links = [link({ patternNormalized: "ROCKET MORTGAGE" })];
    const r = matchLink({ rawMerchant: "ROCKET MORTGAGE PMT 0425", entityId: null }, links);
    expect(r?.id).toBe("l1");
  });

  test("no match → null", () => {
    const links = [link({ patternNormalized: "ROCKET MORTGAGE" })];
    expect(matchLink({ rawMerchant: "STARBUCKS", entityId: null }, links)).toBeNull();
  });

  test("entity on input but only pattern links → pattern still matches", () => {
    const links = [link({ patternNormalized: "ROCKET MORTGAGE" })];
    const r = matchLink({ rawMerchant: "Rocket Mortgage Pmt", entityId: "ent_999" }, links);
    expect(r?.id).toBe("l1");
  });
});

describe("resolveLinkAmount", () => {
  test("full mode applies the whole transaction amount", () => {
    const r = resolveLinkAmount({
      applyMode: "full", txnAbsCents: 180_000,
      fixedAmountCents: null, debtBalanceCents: null, aprBps: null,
    });
    expect(r).toEqual({ appliedCents: 180_000, interestCents: 0 });
  });

  test("fixed mode applies the pinned amount (escrow stripped)", () => {
    const r = resolveLinkAmount({
      applyMode: "fixed", txnAbsCents: 180_000,
      fixedAmountCents: 150_000, debtBalanceCents: null, aprBps: null,
    });
    expect(r).toEqual({ appliedCents: 150_000, interestCents: 0 });
  });

  test("principal mode splits interest out via APR", () => {
    // balance $400,000, 6% APR → monthly interest = 400000_00 * 0.06/12 = 200000¢ ($2,000)
    // payment $2,400 → principal = 240000 - 200000 = 40000¢ ($400)
    const r = resolveLinkAmount({
      applyMode: "principal", txnAbsCents: 240_000,
      fixedAmountCents: null, debtBalanceCents: 40_000_000, aprBps: 600,
    });
    expect(r.interestCents).toBe(200_000);
    expect(r.appliedCents).toBe(40_000);
  });

  test("principal mode floors at 0 when payment is below the month's interest", () => {
    const r = resolveLinkAmount({
      applyMode: "principal", txnAbsCents: 100_000,
      fixedAmountCents: null, debtBalanceCents: 40_000_000, aprBps: 600,
    });
    expect(r.appliedCents).toBe(0);
  });

  test("principal mode caps at the outstanding balance", () => {
    // tiny balance, large payment → principal can't exceed balance
    const r = resolveLinkAmount({
      applyMode: "principal", txnAbsCents: 500_000,
      fixedAmountCents: null, debtBalanceCents: 30_000, aprBps: 0,
    });
    expect(r.appliedCents).toBe(30_000);
  });
});

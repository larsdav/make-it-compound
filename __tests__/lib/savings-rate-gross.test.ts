import { blendedSavingsRate, grossSavingsBreakdown, savingsRateBasis, selectRateMonths } from "@/lib/savings-rate";

const NO_PRETAX = { four01kCents: 0, matchCents: 0, hsaCents: 0 };

describe("grossSavingsBreakdown", () => {
  test("no pre-tax → gross rate equals net rate", () => {
    const r = grossSavingsBreakdown([{ income: 10_000, expense: 8_000 }], NO_PRETAX);
    expect(r.netRatePct).toBe(20);
    expect(r.grossRatePct).toBe(20);
    expect(r.hasPretax).toBe(false);
  });

  test("pre-tax lifts the rate above the net rate (the reveal)", () => {
    // 1 month: net income 5000, expense 4000 → net surplus 1000, net rate 20%.
    // Pre-tax: 401k 800 + match 400 + hsa 200 = 1400/mo.
    // gross saved = 1000 + 1400 = 2400; gross income = 5000 + 1400 = 6400.
    // 2400 / 6400 = 37.5% → 38.
    const r = grossSavingsBreakdown([{ income: 5_000, expense: 4_000 }], {
      four01kCents: 800, matchCents: 400, hsaCents: 200,
    });
    expect(r.netRatePct).toBe(20);
    expect(r.grossRatePct).toBe(38);
    expect(r.grossRatePct! > r.netRatePct!).toBe(true);
    expect(r.hasPretax).toBe(true);
  });

  test("components are monthly-averaged so net flow sits beside monthly pre-tax", () => {
    // 2 active months, net surplus 2000 total → 1000/mo cash saved.
    const r = grossSavingsBreakdown(
      [{ income: 5_000, expense: 4_000 }, { income: 5_000, expense: 4_000 }],
      { four01kCents: 800, matchCents: 400, hsaCents: 200 },
    );
    expect(r.months).toBe(2);
    expect(r.components.cashSavedCents).toBe(1_000); // averaged, not 2000
    expect(r.components.four01kCents).toBe(800);
    expect(r.components.matchCents).toBe(400);
    expect(r.components.hsaCents).toBe(200);
    expect(r.totalSavedCents).toBe(2_400);
    expect(r.totalIncomeCents).toBe(6_400);
  });

  test("overspent net month: cash saved floors at 0, pre-tax still counts", () => {
    // net income 5000, expense 6000 → net surplus -1000 (floored to 0 cash saved).
    // pre-tax 1000 → gross saved 1000, gross income 6000 → 16.67% → 17.
    const r = grossSavingsBreakdown([{ income: 5_000, expense: 6_000 }], {
      four01kCents: 1_000, matchCents: 0, hsaCents: 0,
    });
    expect(r.netRatePct).toBe(-20);
    expect(r.components.cashSavedCents).toBe(0);
    expect(r.grossRatePct).toBe(17);
  });

  test("no income at all → null rates", () => {
    const r = grossSavingsBreakdown([], NO_PRETAX);
    expect(r.netRatePct).toBeNull();
    expect(r.grossRatePct).toBeNull();
    expect(r.hasPretax).toBe(false);
  });

  test("pre-tax with no measured income still yields a gross rate", () => {
    // Edge: brand-new user, no transactions yet, but declared 401k.
    const r = grossSavingsBreakdown([], { four01kCents: 500, matchCents: 0, hsaCents: 0 });
    expect(r.netRatePct).toBeNull();
    // gross income = 0 net + 500 pretax = 500; saved = 500 → 100%.
    expect(r.grossRatePct).toBe(100);
    expect(r.hasPretax).toBe(true);
  });

  test("negative pre-tax inputs are clamped to 0", () => {
    const r = grossSavingsBreakdown([{ income: 10_000, expense: 8_000 }], {
      four01kCents: -500, matchCents: 0, hsaCents: 0,
    });
    expect(r.grossRatePct).toBe(20);
    expect(r.hasPretax).toBe(false);
  });

  test("takeHome + taxes + pretax reconstruct the denominator (FIRE basis)", () => {
    // No declared gross → FIRE basis: taxes excluded, take-home = net income.
    const r = grossSavingsBreakdown([{ income: 5_000, expense: 4_000 }], {
      four01kCents: 800, matchCents: 400, hsaCents: 200,
    });
    expect(r.usingDeclaredGross).toBe(false);
    expect(r.takeHomeCents).toBe(5_000);
    expect(r.taxesCents).toBe(0);
    // take-home + taxes + 401k + match + hsa === denominator
    expect(r.takeHomeCents + r.taxesCents + 800 + 400 + 200).toBe(r.totalIncomeCents);
  });

  describe("declared gross (true-gross basis)", () => {
    test("declared gross folds income tax into the denominator and lowers the rate", () => {
      // net income 5000, expense 4000 → surplus 1000. pretax 800+400+200=1400.
      // gross 7000 → taxes = 7000 − (5000 + 800 + 200) = 1000.
      // denominator = gross + match = 7000 + 400 = 7400.
      // saved = 1000 + 1400 = 2400 → 2400/7400 = 32.4% → 32 (below the 38 FIRE rate).
      const r = grossSavingsBreakdown(
        [{ income: 5_000, expense: 4_000 }],
        { four01kCents: 800, matchCents: 400, hsaCents: 200 },
        7_000,
      );
      expect(r.usingDeclaredGross).toBe(true);
      expect(r.takeHomeCents).toBe(5_000);
      expect(r.taxesCents).toBe(1_000);
      expect(r.totalIncomeCents).toBe(7_400);
      expect(r.totalSavedCents).toBe(2_400);
      expect(r.grossRatePct).toBe(32);
      // Income stack still reconciles to the denominator.
      expect(r.takeHomeCents + r.taxesCents + 800 + 400 + 200).toBe(r.totalIncomeCents);
    });

    test("gross below pre-tax-inclusive take-home is inconsistent → falls back to FIRE basis", () => {
      // gross 4000 < take-home 5000 → ignore it, use FIRE basis (rate 38, taxes 0).
      const r = grossSavingsBreakdown(
        [{ income: 5_000, expense: 4_000 }],
        { four01kCents: 800, matchCents: 400, hsaCents: 200 },
        4_000,
      );
      expect(r.usingDeclaredGross).toBe(false);
      expect(r.taxesCents).toBe(0);
      expect(r.grossRatePct).toBe(38);
    });

    test("declared gross is monthly-averaged against multi-month net flow", () => {
      // 2 active months, net surplus 2000 total → 1000/mo cash saved, 5000/mo take-home.
      // gross 7000/mo → taxes = 7000 − (5000 + 800 + 200) = 1000. denom = 7400.
      const r = grossSavingsBreakdown(
        [{ income: 5_000, expense: 4_000 }, { income: 5_000, expense: 4_000 }],
        { four01kCents: 800, matchCents: 400, hsaCents: 200 },
        7_000,
      );
      expect(r.months).toBe(2);
      expect(r.takeHomeCents).toBe(5_000);
      expect(r.taxesCents).toBe(1_000);
      expect(r.totalIncomeCents).toBe(7_400);
      expect(r.grossRatePct).toBe(32);
    });

    test("gross with no employer match uses gross alone as the denominator", () => {
      // surplus 1000, pretax 401k 1000 only. gross 7000 → taxes = 7000 − 6000 = 1000.
      // denom = gross + 0 match = 7000. saved = 1000 + 1000 = 2000 → 28.6% → 29.
      const r = grossSavingsBreakdown(
        [{ income: 5_000, expense: 4_000 }],
        { four01kCents: 1_000, matchCents: 0, hsaCents: 0 },
        7_000,
      );
      expect(r.usingDeclaredGross).toBe(true);
      expect(r.totalIncomeCents).toBe(7_000);
      expect(r.grossRatePct).toBe(29);
    });

    test("null/zero declared gross keeps the FIRE basis", () => {
      const base = { four01kCents: 800, matchCents: 400, hsaCents: 200 };
      const rows = [{ income: 5_000, expense: 4_000 }];
      expect(grossSavingsBreakdown(rows, base, null).usingDeclaredGross).toBe(false);
      expect(grossSavingsBreakdown(rows, base, 0).usingDeclaredGross).toBe(false);
      expect(grossSavingsBreakdown(rows, base, null).grossRatePct).toBe(38);
    });
  });

  describe("declared take-home (4th arg) sets the take-home basis", () => {
    test("declared > measured: take-home floors to declared, tax residual uses it", () => {
      // Measured deposits average 4821/mo; user declared take-home 6125 + gross 9956.
      // Without the declared floor, taxes = 9956 − (4821 + 0 + 0) = 5135 (inflated).
      // With it, take-home = 6125 and taxes = 9956 − 6125 = 3831 (honest).
      const r = grossSavingsBreakdown(
        [{ income: 4_821, expense: 3_821 }],
        NO_PRETAX,
        9_956,   // declared gross
        6_125,   // declared take-home
      );
      expect(r.takeHomeCents).toBe(6_125);
      expect(r.usingDeclaredGross).toBe(true);
      expect(r.taxesCents).toBe(3_831);
      // Income stack still reconciles to the denominator (gross + 0 match).
      expect(r.takeHomeCents + r.taxesCents).toBe(r.totalIncomeCents);
    });

    test("declared ≤ measured: measured deposits win (declared is only a floor)", () => {
      // Measured 5000 > declared 4000 → use measured. FIRE basis, no gross.
      const r = grossSavingsBreakdown(
        [{ income: 5_000, expense: 4_000 }],
        { four01kCents: 800, matchCents: 400, hsaCents: 200 },
        null,
        4_000,
      );
      expect(r.takeHomeCents).toBe(5_000);
      expect(r.totalIncomeCents).toBe(6_400); // 5000 + pretax, unchanged from no-declared
      expect(r.grossRatePct).toBe(38);
    });

    test("omitting the arg preserves measured-only behaviour", () => {
      const rows = [{ income: 5_000, expense: 4_000 }];
      const base = { four01kCents: 800, matchCents: 400, hsaCents: 200 };
      expect(grossSavingsBreakdown(rows, base, 7_000).takeHomeCents)
        .toBe(grossSavingsBreakdown(rows, base, 7_000, undefined).takeHomeCents);
    });

    test("FIRE basis: declared floor raises the denominator (honest income basis)", () => {
      // No gross. Measured take-home 4821, declared 6125 → basis take-home 6125.
      // denom = 6125 + 0 pretax = 6125; saved = cash surplus 1000 → 16%.
      const r = grossSavingsBreakdown(
        [{ income: 4_821, expense: 3_821 }],
        NO_PRETAX,
        null,
        6_125,
      );
      expect(r.usingDeclaredGross).toBe(false);
      expect(r.takeHomeCents).toBe(6_125);
      expect(r.totalIncomeCents).toBe(6_125);
      expect(r.taxesCents).toBe(0);
    });
  });

  describe("earmarked transfers (5th arg) credit deliberate savings/investing", () => {
    test("credits transfers explicitly without double-counting a positive surplus", () => {
      // surplus 2000; earmarked saving 800 + investing 400 = 1200.
      // cashSaved = max(0, 2000 − 1200) = 800; saved = 800 + 1200 = 2000 (= surplus).
      // FIRE: income = 6000 → 2000/6000 = 33.
      const r = grossSavingsBreakdown([{ income: 6_000, expense: 4_000 }], NO_PRETAX, null, null,
        { savingCents: 800, investingCents: 400 });
      expect(r.components.cashSavedCents).toBe(800);
      expect(r.components.savingsTransferCents).toBe(800);
      expect(r.components.investTransferCents).toBe(400);
      expect(r.totalSavedCents).toBe(2_000); // no double count vs surplus
      expect(r.grossRatePct).toBe(33);
    });

    test("credits transfers fully even when net cash flow is negative", () => {
      // surplus −1000; earmarked saving 600 + investing 400 = 1000 (funded by drawdown).
      // cashSaved = max(0, −1000 − 1000) = 0; saved = 0 + 1000 = 1000. income 4000 → 25.
      const r = grossSavingsBreakdown([{ income: 4_000, expense: 5_000 }], NO_PRETAX, null, null,
        { savingCents: 600, investingCents: 400 });
      expect(r.netRatePct).toBe(-25);
      expect(r.components.cashSavedCents).toBe(0);
      expect(r.components.savingsTransferCents).toBe(600);
      expect(r.components.investTransferCents).toBe(400);
      expect(r.totalSavedCents).toBe(1_000);
      expect(r.grossRatePct).toBe(25);
    });

    test("omitting earmarked keeps the pure net-surplus model", () => {
      const r = grossSavingsBreakdown([{ income: 6_000, expense: 4_000 }], NO_PRETAX);
      expect(r.components.savingsTransferCents).toBe(0);
      expect(r.components.investTransferCents).toBe(0);
      expect(r.components.cashSavedCents).toBe(2_000);
      expect(r.grossRatePct).toBe(33);
    });

    test("earmarked is monthly and sits beside the monthly-averaged net flow", () => {
      // 2 months, surplus 2000 total → 1000/mo. earmarked monthly saving 300.
      // cashSaved = max(0, 1000 − 300) = 700; saved = 700 + 300 = 1000/mo. income 5000/mo → 20.
      const r = grossSavingsBreakdown(
        [{ income: 5_000, expense: 4_000 }, { income: 5_000, expense: 4_000 }],
        NO_PRETAX, null, null, { savingCents: 300, investingCents: 0 });
      expect(r.months).toBe(2);
      expect(r.components.cashSavedCents).toBe(700);
      expect(r.components.savingsTransferCents).toBe(300);
      expect(r.totalSavedCents).toBe(1_000);
      expect(r.grossRatePct).toBe(20);
    });
  });
});

describe("savingsRateBasis (shared core)", () => {
  test("FIRE basis: income = take-home + pretax, no taxes", () => {
    const b = savingsRateBasis({
      takeHomeCents: 5_000, cashSavedCents: 1_000,
      four01kCents: 800, matchCents: 400, hsaCents: 200,
    });
    expect(b.usingDeclaredGross).toBe(false);
    expect(b.taxesCents).toBe(0);
    expect(b.incomeCents).toBe(6_400);
    expect(b.savedCents).toBe(2_400);
  });

  test("true-gross basis: income = gross + match, taxes are the residual", () => {
    const b = savingsRateBasis({
      takeHomeCents: 5_000, cashSavedCents: 1_000,
      four01kCents: 800, matchCents: 400, hsaCents: 200,
      grossIncomeCents: 7_000,
    });
    expect(b.usingDeclaredGross).toBe(true);
    expect(b.taxesCents).toBe(1_000);        // 7000 − 5000 − 800 − 200
    expect(b.incomeCents).toBe(7_400);       // gross + match
    expect(b.savedCents).toBe(2_400);
  });

  test("cashSaved is floored at 0 so overspending still counts pre-tax", () => {
    const b = savingsRateBasis({
      takeHomeCents: 5_000, cashSavedCents: -1_000,
      four01kCents: 1_000, matchCents: 0, hsaCents: 0,
    });
    expect(b.savedCents).toBe(1_000);        // floored 0 + 1000 pretax
    expect(b.incomeCents).toBe(6_000);
  });

  test("inconsistent gross (below pre-tax-inclusive take-home) falls back to FIRE", () => {
    const b = savingsRateBasis({
      takeHomeCents: 5_000, cashSavedCents: 1_000,
      four01kCents: 800, matchCents: 400, hsaCents: 200,
      grossIncomeCents: 4_000,
    });
    expect(b.usingDeclaredGross).toBe(false);
    expect(b.taxesCents).toBe(0);
    expect(b.incomeCents).toBe(6_400);
  });

  test("earmarked savings add to the numerator only, never the denominator", () => {
    const b = savingsRateBasis({
      takeHomeCents: 5_000, cashSavedCents: 500,
      four01kCents: 0, matchCents: 0, hsaCents: 0,
      earmarkedSavedCents: 700,
    });
    expect(b.incomeCents).toBe(5_000);   // unchanged by earmarked
    expect(b.savedCents).toBe(1_200);    // 500 cash + 700 earmarked
  });
});

describe("selectRateMonths (drop the in-progress current month)", () => {
  const rows = [
    { month: "2026-03", income: 6_000, expense: 5_000 },
    { month: "2026-04", income: 6_000, expense: 5_000 },
    { month: "2026-05", income: 6_000, expense: 5_000 },
    { month: "2026-06", income: 0,     expense: 600 }, // partial current month
  ];

  test("drops the current month when completed months have activity", () => {
    const r = selectRateMonths(rows, "2026-06");
    expect(r.excludedCurrent).toBe(true);
    expect(r.rows).toHaveLength(3);
    expect(r.rows.every((m) => m.month !== "2026-06")).toBe(true);
  });

  test("the partial current month no longer drags the blended rate", () => {
    // With the partial month: income 18000, expense 15600 → 13%.
    // Without it: income 18000, expense 15000 → 17%.
    const withCurrent = blendedSavingsRate(rows).rate;
    const withoutCurrent = blendedSavingsRate(selectRateMonths(rows, "2026-06").rows).rate;
    expect(withCurrent).toBe(13);
    expect(withoutCurrent).toBe(17);
  });

  test("brand-new user (only the current month has data) keeps it as a fallback", () => {
    const onlyCurrent = [
      { month: "2026-05", income: 0, expense: 0 },
      { month: "2026-06", income: 3_000, expense: 2_000 },
    ];
    const r = selectRateMonths(onlyCurrent, "2026-06");
    expect(r.excludedCurrent).toBe(false);
    expect(r.rows).toHaveLength(2);
  });
});

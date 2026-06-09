import {
  detectNetWorthMilestone,
  ladderThresholdsUpTo,
} from "@/lib/milestones/net-worth";

describe("ladderThresholdsUpTo", () => {
  it("always includes the full fixed rung set", () => {
    const rungs = ladderThresholdsUpTo(12_000_00);
    expect(rungs).toEqual([1_000_00, 5_000_00, 10_000_00, 25_000_00, 50_000_00, 100_000_00]);
  });

  it("includes $100k exactly at the ceiling", () => {
    expect(ladderThresholdsUpTo(100_000_00)).toContain(100_000_00);
  });

  it("extends by $100k steps above the top fixed rung", () => {
    const rungs = ladderThresholdsUpTo(350_000_00);
    expect(rungs).toContain(200_000_00);
    expect(rungs).toContain(300_000_00);
    expect(rungs).not.toContain(400_000_00);
  });
});

describe("detectNetWorthMilestone", () => {
  it("returns null for non-positive net worth", () => {
    expect(detectNetWorthMilestone(0, 0, 0)).toBeNull();
    expect(detectNetWorthMilestone(-5_000_00, 0, -6_000_00)).toBeNull();
  });

  it("celebrates a newly-crossed ladder rung", () => {
    const m = detectNetWorthMilestone(11_000_00, 9_500_00, 9_500_00);
    expect(m).not.toBeNull();
    expect(m!.kind).toBe("ladder");
    expect(m!.amountCents).toBe(10_000_00);
    expect(m!.key).toBe("1000000");
  });

  it("reports the HIGHEST rung crossed when several are passed at once", () => {
    // A big inflow jumps from $800 to $30k — crosses $1k, $5k, $10k, $25k.
    const m = detectNetWorthMilestone(30_000_00, 800_00, 800_00);
    expect(m!.kind).toBe("ladder");
    expect(m!.amountCents).toBe(25_000_00);
  });

  it("does NOT re-fire a rung already crossed in a prior month", () => {
    // prev already above $10k; current still above but below $25k → no new rung.
    const m = detectNetWorthMilestone(12_000_00, 11_000_00, 11_000_00);
    // Not a ladder rung; but it IS a fresh all-time high over the prior peak.
    expect(m!.kind).toBe("all_time_high");
  });

  it("celebrates a fresh all-time high when no rung is crossed", () => {
    const m = detectNetWorthMilestone(13_500_00, 12_000_00, 12_000_00);
    expect(m).not.toBeNull();
    expect(m!.kind).toBe("all_time_high");
    expect(m!.key).toBe("ath");
    expect(m!.amountCents).toBe(13_500_00);
  });

  it("prefers a crossed ladder rung over a bare all-time high", () => {
    // Crosses $50k AND is an all-time high — the rung wins.
    const m = detectNetWorthMilestone(51_000_00, 48_000_00, 48_000_00);
    expect(m!.kind).toBe("ladder");
    expect(m!.amountCents).toBe(50_000_00);
  });

  it("returns null when not a new rung and not a fresh peak", () => {
    // Below the prior peak, no rung crossed.
    expect(detectNetWorthMilestone(12_000_00, 20_000_00, 13_000_00)).toBeNull();
  });

  it("does not treat the very first snapshot (no history) as an all-time high", () => {
    // priorPeak 0 means no history — a first reading shouldn't fire ATH, only
    // a genuine ladder crossing from a zero baseline.
    const m = detectNetWorthMilestone(2_000_00, 0, 0);
    expect(m!.kind).toBe("ladder");
    expect(m!.amountCents).toBe(1_000_00);
  });
});

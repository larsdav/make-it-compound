import { computeWaterfallProgress } from "@/lib/planning/waterfall";
import { DEFAULT_WATERFALL } from "@/lib/planning/settings";
import { CONTRIBUTION_LIMITS } from "@/lib/planning/limits";

const limits2026 = CONTRIBUTION_LIMITS[2026]!;

const ctx = {
  limits:       limits2026,
  yearFraction: 0.5,
  pretaxMonthly: { p401kCents: 1_000_00, matchCents: 500_00, hsaCents: 700_00 },
  birthYears:   [] as number[],
  currentYear:  2026,
};

describe("computeWaterfallProgress", () => {
  it("'max' steps target the IRS limit for the vehicle (HSA respects coverage)", () => {
    const res = computeWaterfallProgress(DEFAULT_WATERFALL, ctx);
    const byKey = Object.fromEntries(res.steps.map((s) => [s.key, s]));
    expect(byKey.hsa!.annualTargetCents).toBe(limits2026.limitHsaFamilyCents);
    expect(byKey.roth_ira!.annualTargetCents).toBe(limits2026.limitIraCents);
    expect(byKey.traditional_401k!.annualTargetCents).toBe(limits2026.limit401kCents);
    expect(byKey.employer_match!.annualTargetCents).toBeNull();
    expect(byKey.taxable!.annualTargetCents).toBeNull();
  });

  it("manual YTD always beats the payroll estimate", () => {
    const config = JSON.parse(JSON.stringify(DEFAULT_WATERFALL)) as typeof DEFAULT_WATERFALL;
    const hsa = config.steps.find((s) => s.key === "hsa")!;
    hsa.manualYtdCents = 1_234_00;
    const res = computeWaterfallProgress(config, ctx);
    const step = res.steps.find((s) => s.key === "hsa")!;
    expect(step.ytdCents).toBe(1_234_00);
    expect(step.ytdSource).toBe("manual");
  });

  it("payroll-derived steps are labeled 'estimated'; undetectable steps stay null", () => {
    const res = computeWaterfallProgress(DEFAULT_WATERFALL, ctx);
    const byKey = Object.fromEntries(res.steps.map((s) => [s.key, s]));
    // 401k: $1,000/mo × 12 × 0.5 = $6,000 estimated.
    expect(byKey.traditional_401k!.ytdCents).toBe(6_000_00);
    expect(byKey.traditional_401k!.ytdSource).toBe("estimated");
    // Roth IRA (backdoor) is undetectable — never estimated.
    expect(byKey.roth_ira!.ytdCents).toBeNull();
    expect(byKey.roth_ira!.ytdSource).toBeNull();
  });

  it("no limits row → limitsUnavailable and target-less max steps (no stale fallback)", () => {
    const res = computeWaterfallProgress(DEFAULT_WATERFALL, { ...ctx, limits: null });
    expect(res.limitsUnavailable).toBe(true);
    for (const s of res.steps) expect(s.annualTargetCents).toBeNull();
  });

  it("catch-up amounts are footnotes, never added to targets", () => {
    const res = computeWaterfallProgress(DEFAULT_WATERFALL, {
      ...ctx,
      birthYears: [1970], // age 56 in 2026 → both notes
    });
    expect(res.catchUpNotes.length).toBe(2);
    const k401 = res.steps.find((s) => s.key === "traditional_401k")!;
    expect(k401.annualTargetCents).toBe(limits2026.limit401kCents); // base, not base+catchup
  });

  it("fraction caps at 1 even when YTD exceeds the limit", () => {
    const config = JSON.parse(JSON.stringify(DEFAULT_WATERFALL)) as typeof DEFAULT_WATERFALL;
    config.steps.find((s) => s.key === "roth_ira")!.manualYtdCents = 99_999_00;
    const res = computeWaterfallProgress(config, ctx);
    expect(res.steps.find((s) => s.key === "roth_ira")!.fraction).toBe(1);
  });
});

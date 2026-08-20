/**
 * Custom-method unit tests (Sprint 4): template validation + warnings,
 * snapshot building/parsing, effective-target resolution, the live-color
 * cascade, and the custom arm of the status ladder.
 * Behavioral contract: specs/budget-methods.md.
 */

import {
  templateWarnings,
  validateTemplateInput,
  type CustomTemplateInput,
  type CustomTemplateRow,
} from "@/lib/budget-methods/custom/templates";
import {
  bucketsWithLiveColors,
  buildTemplateSnapshot,
  effectiveTargetCents,
  templateSnapshotSchema,
} from "@/lib/budget-methods/custom/setup";
import { computeBudgetSetupStatus, parseCustomMethodData, type BudgetSetupRow } from "@/lib/budget-methods/setup";

const DAY_MS = 86_400_000;
function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

function templateInput(overrides: Partial<CustomTemplateInput> = {}): CustomTemplateInput {
  return {
    name:        "The 7-Bucket Framework",
    description: "A framework",
    is_active:   true,
    buckets: [
      {
        name: "Tithe", target_type: "fixed_amount", target_value: 50_000,
        example_transactions: ["Church donation"], color_ramp: "teal", sort_order: 0,
      },
      {
        name: "Lifestyle", target_type: "percentage", target_value: 30,
        example_transactions: ["Dining out", "Movies", "Hobbies"], color_ramp: "amber", sort_order: 1,
      },
    ],
    ...overrides,
  };
}

describe("validateTemplateInput", () => {
  it("accepts a coherent template", () => {
    expect(validateTemplateInput(templateInput())).toEqual([]);
  });

  it("rejects duplicate bucket names case-insensitively", () => {
    const input = templateInput();
    input.buckets[1]!.name = "tithe";
    expect(validateTemplateInput(input).map((i) => i.code)).toContain("duplicate_bucket_names");
  });

  it("rejects percentage buckets summing over 100", () => {
    const input = templateInput({
      buckets: [
        { name: "A", target_type: "percentage", target_value: 60, example_transactions: [], color_ramp: "teal", sort_order: 0 },
        { name: "B", target_type: "percentage", target_value: 50, example_transactions: [], color_ramp: "amber", sort_order: 1 },
      ],
    });
    expect(validateTemplateInput(input).map((i) => i.code)).toContain("percentage_sum_exceeded");
  });

  it("rejects a targeted bucket without a target value", () => {
    const input = templateInput();
    delete input.buckets[0]!.target_value;
    expect(validateTemplateInput(input).map((i) => i.code)).toContain("target_value_invalid");
  });

  it("rejects an untargeted bucket carrying a target value", () => {
    const input = templateInput({
      buckets: [
        { name: "A", target_type: "untargeted", target_value: 100, example_transactions: [], color_ramp: "teal", sort_order: 0 },
        { name: "B", target_type: "fixed_amount", target_value: 100, example_transactions: [], color_ramp: "amber", sort_order: 1 },
      ],
    });
    expect(validateTemplateInput(input).map((i) => i.code)).toContain("target_value_invalid");
  });
});

describe("templateWarnings", () => {
  it("warns on buckets without example transactions", () => {
    const input = templateInput({
      buckets: [
        { name: "Mystery", target_type: "untargeted", example_transactions: [], color_ramp: "gray", sort_order: 0 },
        { name: "Bills", target_type: "fixed_amount", target_value: 1, example_transactions: ["Rent"], color_ramp: "teal", sort_order: 1 },
      ],
    });
    expect(templateWarnings(input).join(" ")).toContain("Mystery");
  });

  it("warns on similar bucket names (Savings vs Save)", () => {
    const input = templateInput({
      buckets: [
        { name: "Savings", target_type: "untargeted", example_transactions: ["x"], color_ramp: "teal", sort_order: 0 },
        { name: "Save", target_type: "untargeted", example_transactions: ["y"], color_ramp: "amber", sort_order: 1 },
      ],
    });
    expect(templateWarnings(input).some((w) => w.includes("similar names"))).toBe(true);
  });
});

function templateRow(): CustomTemplateRow {
  return {
    id:          "00000000-0000-0000-0000-00000000000a",
    coachId:     "00000000-0000-0000-0000-00000000000b",
    name:        "The 7-Bucket Framework",
    description: "Desc",
    isActive:    true,
    updatedAt:   isoDaysAgo(1),
    buckets: [
      {
        id: "00000000-0000-0000-0000-000000000001", name: "Tithe", description: "Giving",
        targetType: "fixed_amount", targetValue: 50_000, exampleTransactions: ["Church"],
        colorRamp: "teal", sortOrder: 0, isArchived: false,
      },
      {
        id: "00000000-0000-0000-0000-000000000002", name: "Lifestyle", description: null,
        targetType: "percentage", targetValue: 30, exampleTransactions: [],
        colorRamp: "amber", sortOrder: 1, isArchived: false,
      },
      {
        id: "00000000-0000-0000-0000-000000000003", name: "Old bucket", description: null,
        targetType: "untargeted", targetValue: null, exampleTransactions: [],
        colorRamp: "gray", sortOrder: 2, isArchived: true,
      },
    ],
  };
}

describe("buildTemplateSnapshot", () => {
  it("excludes archived buckets and round-trips through the schema", () => {
    const snapshot = buildTemplateSnapshot(templateRow());
    expect(snapshot.buckets.map((b) => b.name)).toEqual(["Tithe", "Lifestyle"]);
    const parsed = templateSnapshotSchema.safeParse(JSON.parse(JSON.stringify(snapshot)));
    expect(parsed.success).toBe(true);
  });

  it("tolerates an unknown color_ramp in a stored snapshot (falls back to gray)", () => {
    const snapshot = buildTemplateSnapshot(templateRow());
    const raw = JSON.parse(JSON.stringify(snapshot)) as { buckets: Array<{ color_ramp: string }> };
    raw.buckets[0]!.color_ramp = "ultraviolet";
    const parsed = templateSnapshotSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.buckets[0]!.color_ramp).toBe("gray");
  });
});

describe("effectiveTargetCents", () => {
  const targets = new Map([["b1", 12_345]]);

  it("personalized client target wins over the coach value", () => {
    expect(effectiveTargetCents(
      { id: "b1", target_type: "fixed_amount", target_value: 50_000 },
      targets, 500_000,
    )).toBe(12_345);
  });

  it("fixed_amount falls back to the coach's cents", () => {
    expect(effectiveTargetCents(
      { id: "b2", target_type: "fixed_amount", target_value: 50_000 },
      targets, 500_000,
    )).toBe(50_000);
  });

  it("percentage derives from income", () => {
    expect(effectiveTargetCents(
      { id: "b2", target_type: "percentage", target_value: 30 },
      targets, 500_000,
    )).toBe(150_000);
  });

  it("percentage without income is null", () => {
    expect(effectiveTargetCents(
      { id: "b2", target_type: "percentage", target_value: 30 },
      targets, null,
    )).toBeNull();
  });

  it("untargeted without a personal target is null", () => {
    expect(effectiveTargetCents(
      { id: "b2", target_type: "untargeted", target_value: null },
      targets, 500_000,
    )).toBeNull();
  });
});

describe("bucketsWithLiveColors", () => {
  it("cascades the LIVE template color when the bucket still exists, keeps snapshot color otherwise", () => {
    const snapshot = buildTemplateSnapshot(templateRow());
    const live = templateRow();
    live.buckets[0]!.colorRamp = "purple"; // coach recolored Tithe
    const buckets = bucketsWithLiveColors(snapshot, live.buckets);
    expect(buckets.find((b) => b.name === "Tithe")!.color_ramp).toBe("purple");
    // A bucket missing from the live template keeps its snapshot color.
    const orphanSnapshot = { ...snapshot, buckets: [...snapshot.buckets, { ...snapshot.buckets[0]!, id: "gone", color_ramp: "pink" as const }] };
    expect(bucketsWithLiveColors(orphanSnapshot, live.buckets).find((b) => b.id === "gone")!.color_ramp).toBe("pink");
  });
});

describe("parseCustomMethodData", () => {
  it("reads stored custom method_data", () => {
    expect(parseCustomMethodData(JSON.stringify({ template_id: "t1", bucket_count: 7 })))
      .toEqual({ template_id: "t1", bucket_count: 7 });
  });

  it("never throws on corrupt data", () => {
    expect(parseCustomMethodData("not-json")).toEqual({ template_id: null, bucket_count: 0 });
    expect(parseCustomMethodData(null)).toEqual({ template_id: null, bucket_count: 0 });
  });
});

describe("computeBudgetSetupStatus — custom arm", () => {
  function customSetup(): BudgetSetupRow {
    return {
      id: "00000000-0000-0000-0000-000000000001",
      userId: "00000000-0000-0000-0000-000000000002",
      budgetMethod: "custom",
      setupVersion: 1,
      monthlyIncomeCents: 500_000,
      incomeSource: "setup",
      methodData: { daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 },
      zeroBasedData: { category_count: 0, income_assigned_cents: 0 },
      fiftyThirtyTwentyData: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 },
      customData: { template_id: "t1", bucket_count: 4 },
      payYourselfFirstData: { savings_target_type: "percentage", savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0 , savings_target_basis: "take_home" as const},
      envelopeData: { envelope_count: 0, funded_total_cents: 0, unfunded_income_cents: 0 },
      completedAt: isoDaysAgo(10),
      createdAt: isoDaysAgo(12),
      updatedAt: isoDaysAgo(10),
    };
  }
  const healthy = {
    daytodayActualCents:   0,
    sinkingFundUpdatedAts: [],
    lastTransactionAt:     isoDaysAgo(1),
  };

  it("on_track when no bucket is over target", () => {
    expect(computeBudgetSetupStatus({ setup: customSetup(), ...healthy, customBucketsOverTarget: 0 })).toBe("on_track");
  });

  it("over_budget when any bucket exceeds its target beyond tolerance", () => {
    expect(computeBudgetSetupStatus({ setup: customSetup(), ...healthy, customBucketsOverTarget: 1 })).toBe("over_budget");
  });
});

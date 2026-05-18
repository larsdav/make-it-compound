/**
 * Tests for schemas/domain/coach.ts.
 */

import {
  coachConnectionCodeSchema,
  COACH_CODE_ALPHABET,
  COACH_CODE_PREFIX,
  COACH_CODE_LENGTH,
  coachConnectionStatusSchema,
  coachConnectionSchema,
  connectCoachInputSchema,
  coachAccessLogSchema,
  coachActionSchema,
} from "@/schemas/domain/coach";

describe("coachConnectionCodeSchema", () => {
  it("accepts a well-formed code", () => {
    expect(coachConnectionCodeSchema.parse("MIC-AB23C4")).toBe("MIC-AB23C4");
  });

  it("normalises by trimming and upper-casing", () => {
    expect(coachConnectionCodeSchema.parse(" mic-ab23c4 ")).toBe("MIC-AB23C4");
  });

  it("rejects codes with ambiguous characters", () => {
    // 0, 1, I, L, O are excluded from the alphabet.
    for (const bad of ["MIC-0BCDEF", "MIC-1BCDEF", "MIC-IBCDEF", "MIC-LBCDEF", "MIC-OBCDEF"]) {
      expect(coachConnectionCodeSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("rejects wrong-length codes", () => {
    expect(coachConnectionCodeSchema.safeParse("MIC-AB23C").success).toBe(false);
    expect(coachConnectionCodeSchema.safeParse("MIC-AB23C45").success).toBe(false);
  });

  it("rejects missing prefix", () => {
    expect(coachConnectionCodeSchema.safeParse("AB23C4").success).toBe(false);
    expect(coachConnectionCodeSchema.safeParse("XYZ-AB23C4").success).toBe(false);
  });
});

describe("coach code alphabet integrity", () => {
  it("has 31 chars (no 0, 1, I, L, O)", () => {
    expect(COACH_CODE_ALPHABET).toHaveLength(31);
    expect(COACH_CODE_ALPHABET).not.toMatch(/[01ILO]/);
  });

  it("has the documented prefix and length", () => {
    expect(COACH_CODE_PREFIX).toBe("MIC-");
    expect(COACH_CODE_LENGTH).toBe(6);
  });
});

describe("coachConnectionStatusSchema", () => {
  it("accepts the three lifecycle values", () => {
    for (const v of ["pending", "active", "removed"]) {
      expect(coachConnectionStatusSchema.safeParse(v).success).toBe(true);
    }
  });
});

describe("coachConnectionSchema", () => {
  const valid = {
    id:           "11111111-1111-4111-8111-111111111111",
    customer_id:  "22222222-2222-4222-8222-222222222222",
    coach_id:     "33333333-3333-4333-8333-333333333333",
    status:       "active" as const,
    invited_at:   "2026-01-01T00:00:00Z",
    accepted_at:  "2026-01-01T00:00:00Z",
    removed_at:   null,
    created_at:   "2026-01-01T00:00:00Z",
    updated_at:   "2026-01-01T00:00:00Z",
  };

  it("accepts a well-formed row", () => {
    expect(coachConnectionSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects non-uuid customer_id or coach_id", () => {
    expect(coachConnectionSchema.safeParse({ ...valid, coach_id: "x" }).success).toBe(false);
  });
});

describe("connectCoachInputSchema", () => {
  it("accepts the normalised code", () => {
    expect(connectCoachInputSchema.safeParse({ code: "MIC-AB23C4" }).success).toBe(true);
  });

  it("normalises lowercase input", () => {
    const r = connectCoachInputSchema.parse({ code: "mic-ab23c4" });
    expect(r.code).toBe("MIC-AB23C4");
  });

  it("rejects empty body", () => {
    expect(connectCoachInputSchema.safeParse({}).success).toBe(false);
  });
});

describe("coachActionSchema", () => {
  it("constrains action strings to the documented set", () => {
    expect(coachActionSchema.safeParse("view_dashboard").success).toBe(true);
    expect(coachActionSchema.safeParse("delete_account").success).toBe(false);
  });
});

describe("coachAccessLogSchema", () => {
  const valid = {
    id:           "11111111-1111-4111-8111-111111111111",
    coach_id:     "22222222-2222-4222-8222-222222222222",
    customer_id:  "33333333-3333-4333-8333-333333333333",
    action:       "view_dashboard",
    metadata:     { ip: "1.2.3.4" },
    created_at:   "2026-01-01T00:00:00Z",
  };

  it("accepts a row with metadata", () => {
    expect(coachAccessLogSchema.safeParse(valid).success).toBe(true);
  });

  it("accepts a row with null metadata", () => {
    expect(coachAccessLogSchema.safeParse({ ...valid, metadata: null }).success).toBe(true);
  });

  it("rejects empty action", () => {
    expect(coachAccessLogSchema.safeParse({ ...valid, action: "" }).success).toBe(false);
  });
});

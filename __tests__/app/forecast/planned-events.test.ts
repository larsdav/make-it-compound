/**
 * Tests for the planned-event monthly expansion in lib/forecast.ts.
 * The expansion is pure (no DB) once the seed row is fetched, so we mock
 * env.DB_CORE.prepare to return a fixed result set and assert the shape
 * of getPlannedEvents.
 */

import { getPlannedEvents } from "@/lib/forecast";

function mockEnv(rows: Record<string, unknown>[]) {
  return {
    DB_CORE: {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: rows }),
        }),
      }),
    },
  } as unknown as Parameters<typeof getPlannedEvents>[1];
}

const scope = { userIds: ["u1"], isShared: false, ownerId: "u1", householdId: null };

describe("getPlannedEvents — monthly expansion", () => {
  it("returns one-shot events unchanged", async () => {
    const env = mockEnv([
      { id: "a", kind: "expense", label: "Vet", amountCents: 50_000, occursOn: "2026-06-12", recurrence: "none", note: null },
    ]);
    const out = await getPlannedEvents("u1", env, scope, "2026-08-31");
    expect(out).toHaveLength(1);
    expect(out[0]!.occursOn).toBe("2026-06-12");
  });

  it("expands monthly recurrences inside the window", async () => {
    const env = mockEnv([
      { id: "b", kind: "expense", label: "Allowance", amountCents: 5_000, occursOn: "2026-06-12", recurrence: "monthly", note: null },
    ]);
    const out = await getPlannedEvents("u1", env, scope, "2026-08-31");
    expect(out.map((e) => e.occursOn)).toEqual(["2026-06-12", "2026-07-12", "2026-08-12"]);
    // First occurrence keeps the parent id; expansions get suffixed.
    expect(out[0]!.id).toBe("b");
    expect(out[1]!.id).toBe("b#1");
    expect(out[2]!.id).toBe("b#2");
  });

  it("clamps day-of-month when the next month is shorter", async () => {
    const env = mockEnv([
      { id: "c", kind: "income", label: "Rent payment", amountCents: 100_000, occursOn: "2026-01-31", recurrence: "monthly", note: null },
    ]);
    const out = await getPlannedEvents("u1", env, scope, "2026-04-30");
    // Feb has 28 days in 2026 → Feb 28; Mar back to 31; Apr clamps to 30.
    expect(out.map((e) => e.occursOn)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  it("stops at the window end", async () => {
    const env = mockEnv([
      { id: "d", kind: "expense", label: "Sub", amountCents: 2_000, occursOn: "2026-06-01", recurrence: "monthly", note: null },
    ]);
    const out = await getPlannedEvents("u1", env, scope, "2026-07-15");
    // Jun 1 + Jul 1; Aug 1 is past window so excluded.
    expect(out).toHaveLength(2);
  });

  it("hard-caps expansion to 24 iterations to bound CPU", async () => {
    const env = mockEnv([
      { id: "e", kind: "expense", label: "Forever", amountCents: 100, occursOn: "2026-01-01", recurrence: "monthly", note: null },
    ]);
    // Window 10 years out — would loop forever without the cap.
    const out = await getPlannedEvents("u1", env, scope, "2036-01-01");
    expect(out.length).toBeLessThanOrEqual(24);
  });

  it("returns base rows untouched when windowEnd is omitted", async () => {
    const env = mockEnv([
      { id: "f", kind: "expense", label: "X", amountCents: 100, occursOn: "2026-06-01", recurrence: "monthly", note: null },
    ]);
    const out = await getPlannedEvents("u1", env, scope);
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe("f");
  });
});

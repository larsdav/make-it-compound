/**
 * Tests for lib/subscription.ts — focuses on ensureSubscription idempotency.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const state = {
  select:     { data: null as unknown, error: null as { code?: string; message: string } | null },
  insert:     { data: null as unknown, error: null as { code?: string; message: string } | null },
  refetch:    { data: null as unknown, error: null as { code?: string; message: string } | null },
  insertCalls: 0,
};

function buildChain() {
  return {
    select: jest.fn(() => ({
      eq: jest.fn(() => ({
        maybeSingle: jest.fn(async () => state.select),
        single:      jest.fn(async () => state.refetch),
      })),
    })),
    insert: jest.fn(() => {
      state.insertCalls++;
      return {
        select: jest.fn(() => ({
          single:      jest.fn(async () => state.insert),
          maybeSingle: jest.fn(async () => state.insert),
        })),
      };
    }),
  };
}

const mockFrom = jest.fn(() => buildChain());
jest.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mockFrom }),
}));

import { ensureSubscription, getSubscription } from "@/lib/subscription";

beforeEach(() => {
  jest.clearAllMocks();
  state.select  = { data: null, error: null };
  state.insert  = { data: null, error: null };
  state.refetch = { data: null, error: null };
  state.insertCalls = 0;
  // Restore the default chain builder — previous tests may have replaced the
  // implementation entirely via mockImplementation.
  mockFrom.mockImplementation(() => buildChain());
});

const NOW_ISH = Date.now();
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

describe("ensureSubscription", () => {
  it("returns the existing row without inserting when one exists", async () => {
    const existing = {
      id: "sub-1", user_id: "user-1", plan: "legacy_free", status: "active",
    };
    state.select = { data: existing, error: null };

    const r = await ensureSubscription("user-1");
    expect(r.created).toBe(false);
    expect(r.subscription).toEqual(existing);
    expect(state.insertCalls).toBe(0);
  });

  it("creates a free_trial row when none exists", async () => {
    state.select = { data: null, error: null };
    state.insert = {
      data: {
        id: "sub-new", user_id: "user-1", plan: "free_trial", status: "trialing",
        trial_ends_at: new Date(NOW_ISH + FOURTEEN_DAYS_MS).toISOString(),
      },
      error: null,
    };

    const r = await ensureSubscription("user-1");
    expect(r.created).toBe(true);
    expect(r.subscription.plan).toBe("free_trial");
    expect(r.subscription.status).toBe("trialing");
    expect(state.insertCalls).toBe(1);
  });

  it("sets trial_ends_at ~14 days in the future", async () => {
    state.select = { data: null, error: null };
    // Capture the insert payload by intercepting the chain.
    let capturedPayload: any = null;
    mockFrom.mockImplementation(() => ({
      select: jest.fn(() => ({
        eq: jest.fn(() => ({
          maybeSingle: jest.fn(async () => state.select),
          single:      jest.fn(async () => state.refetch),
        })),
      })),
      insert: jest.fn((payload: any) => {
        capturedPayload = payload;
        return {
          select: jest.fn(() => ({
            single: jest.fn(async () => ({ data: { ...payload, id: "x" }, error: null })),
          })),
        };
      }),
    } as any));

    const before = Date.now();
    await ensureSubscription("user-1");

    expect(capturedPayload.plan).toBe("free_trial");
    expect(capturedPayload.status).toBe("trialing");
    const trialEnds = new Date(capturedPayload.trial_ends_at).getTime();
    expect(trialEnds).toBeGreaterThan(before + FOURTEEN_DAYS_MS - 5_000);
    expect(trialEnds).toBeLessThan(before + FOURTEEN_DAYS_MS + 5_000);
  });

  it("handles race condition — duplicate-key insert returns existing row", async () => {
    state.select  = { data: null, error: null };
    state.insert  = { data: null, error: { code: "23505", message: "duplicate key" } };
    state.refetch = {
      data: { id: "sub-racewinner", user_id: "user-1", plan: "free_trial", status: "trialing" },
      error: null,
    };

    const r = await ensureSubscription("user-1");
    expect(r.created).toBe(false);
    expect(r.subscription.id).toBe("sub-racewinner");
  });

  it("treats unique-constraint message as a duplicate", async () => {
    state.select  = { data: null, error: null };
    state.insert  = { data: null, error: { message: "unique constraint violation" } };
    state.refetch = {
      data: { id: "sub-racewinner-2", user_id: "user-1", plan: "free_trial", status: "trialing" },
      error: null,
    };

    const r = await ensureSubscription("user-1");
    expect(r.created).toBe(false);
    expect(r.subscription.id).toBe("sub-racewinner-2");
  });

  it("throws when the initial read fails with a non-PGRST116 error", async () => {
    state.select = { data: null, error: { code: "08001", message: "connection refused" } };

    await expect(ensureSubscription("user-1")).rejects.toThrow(/connection refused/);
  });

  it("throws when the insert fails with a non-conflict error", async () => {
    state.select = { data: null, error: null };
    state.insert = { data: null, error: { code: "42P01", message: "table not found" } };

    await expect(ensureSubscription("user-1")).rejects.toThrow(/table not found/);
  });
});

describe("getSubscription", () => {
  it("returns the row when present", async () => {
    const row = { id: "sub-1", user_id: "user-1", plan: "active", status: "active" };
    state.select = { data: row, error: null };
    expect(await getSubscription("user-1")).toEqual(row);
  });

  it("returns null when no row", async () => {
    state.select = { data: null, error: null };
    expect(await getSubscription("user-1")).toBeNull();
  });

  it("treats PGRST116 (no rows) as null, not an error", async () => {
    state.select = { data: null, error: { code: "PGRST116", message: "no rows" } };
    expect(await getSubscription("user-1")).toBeNull();
  });

  it("throws on other errors", async () => {
    state.select = { data: null, error: { code: "08001", message: "down" } };
    await expect(getSubscription("user-1")).rejects.toThrow(/down/);
  });
});

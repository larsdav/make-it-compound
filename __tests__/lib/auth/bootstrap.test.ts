/**
 * ensureUserBootstrap — first-touch provisioning shared by the web magic-link
 * callback and the mobile boot endpoint.
 *
 *   1. Inserts the profile row (INSERT OR IGNORE)
 *   2. Reports profileCreated from the insert's row count
 *   3. Seeds defaults ONLY on first creation AND only when asked
 *   4. Ensures the local card-free trial row (ensureSubscription, restored
 *      2026-07-07) and fires `trial_started` only when THIS call created it
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

// Raw mock for assertions; the same object cast to CompoundEnv for calls
// (the widened bootstrap signature types KV_CACHE/ANALYTICS as the real
// bindings — the house mock-env pattern, see recurring-*.test.ts).
const mockEnv = createMockEnv();
const env = mockEnv as unknown as CompoundEnv;

const seedCategoriesMock = jest.fn();
const seedRulesMock = jest.fn();
jest.mock("@/lib/onboarding/default-categories", () => ({
  seedDefaultCategories: (...args: unknown[]) => seedCategoriesMock(...args),
}));
jest.mock("@/lib/onboarding/default-category-rules", () => ({
  seedDefaultCategoryRules: (...args: unknown[]) => seedRulesMock(...args),
}));
const ensureSubscriptionMock = jest.fn();
jest.mock("@/lib/subscription", () => ({
  ensureSubscription: (...args: unknown[]) => ensureSubscriptionMock(...args),
}));
const trackMock = jest.fn();
jest.mock("@/lib/analytics/track", () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = mockEnv.DB_CORE._stmt;
  mockEnv.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  // Default: the INSERT OR IGNORE actually inserted a row.
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  ensureSubscriptionMock.mockResolvedValue(true);
});

describe("ensureUserBootstrap", () => {
  it("inserts the profile row and bootstraps the local free trial", async () => {
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    const result = await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });

    const sql = mockEnv.DB_CORE.prepare.mock.calls[0]![0] as string;
    expect(sql).toContain("INSERT OR IGNORE INTO profiles");
    expect(result.profileCreated).toBe(true);
    expect(ensureSubscriptionMock).toHaveBeenCalledWith(env, USER);
  });

  it("fires trial_started only when the trial row was created by this call", async () => {
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });
    expect(trackMock).toHaveBeenCalledWith(
      env,
      "trial_started",
      expect.objectContaining({ userId: USER }),
    );

    trackMock.mockClear();
    ensureSubscriptionMock.mockResolvedValue(false); // row already existed
    await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("never breaks login when the trial bootstrap throws", async () => {
    ensureSubscriptionMock.mockRejectedValue(new Error("d1 blip"));
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    const result = await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });
    expect(result.profileCreated).toBe(true);
  });

  it("reports profileCreated=false when the row already existed (ignored)", async () => {
    mockEnv.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    const result = await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });
    expect(result.profileCreated).toBe(false);
    expect(seedCategoriesMock).not.toHaveBeenCalled();
    // The trial bootstrap still runs — it's an idempotent no-op on an
    // existing row, and pre-restore accounts pick their trial up here.
    expect(ensureSubscriptionMock).toHaveBeenCalled();
  });

  it("seeds defaults only on first creation when seedDefaultsOnCreate is set", async () => {
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    await ensureUserBootstrap(env, { id: USER, email: "a@test.com" }, { seedDefaultsOnCreate: true });
    expect(seedCategoriesMock).toHaveBeenCalledWith(USER, env.DB_CORE);
    expect(seedRulesMock).toHaveBeenCalledWith(USER, env.DB_CORE);
  });

  it("does NOT seed when seedDefaultsOnCreate is false (web seeds elsewhere)", async () => {
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    await ensureUserBootstrap(env, { id: USER, email: "a@test.com" }, { seedDefaultsOnCreate: false });
    expect(seedCategoriesMock).not.toHaveBeenCalled();
  });
});

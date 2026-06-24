/**
 * ensureUserBootstrap — first-touch provisioning shared by the web magic-link
 * callback and the mobile boot endpoint.
 *
 *   1. Inserts the profile row (INSERT OR IGNORE)
 *   2. Reports profileCreated from the insert's row count
 *   3. Seeds defaults ONLY on first creation AND only when asked
 *
 * NOTE: the local card-free trial bootstrap was removed 2026-06-24 — the trial
 * is now a card-required Paddle trial, so bootstrap creates NO subscriptions row.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const seedCategoriesMock = jest.fn();
const seedRulesMock = jest.fn();
jest.mock("@/lib/onboarding/default-categories", () => ({
  seedDefaultCategories: (...args: unknown[]) => seedCategoriesMock(...args),
}));
jest.mock("@/lib/onboarding/default-category-rules", () => ({
  seedDefaultCategoryRules: (...args: unknown[]) => seedRulesMock(...args),
}));

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  // Default: the INSERT OR IGNORE actually inserted a row.
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("ensureUserBootstrap", () => {
  it("inserts the profile row (no trial bootstrap — Paddle owns the trial now)", async () => {
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    const result = await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });

    const sql = env.DB_CORE.prepare.mock.calls[0]![0] as string;
    expect(sql).toContain("INSERT OR IGNORE INTO profiles");
    expect(result.profileCreated).toBe(true);
  });

  it("reports profileCreated=false when the row already existed (ignored)", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { ensureUserBootstrap } = await import("@/lib/auth/bootstrap");
    const result = await ensureUserBootstrap(env, { id: USER, email: "a@test.com" });
    expect(result.profileCreated).toBe(false);
    expect(seedCategoriesMock).not.toHaveBeenCalled();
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

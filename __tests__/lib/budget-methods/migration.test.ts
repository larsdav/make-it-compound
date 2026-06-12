/**
 * Tests for the existing-user budget-method migration helpers
 * (lib/budget-methods/migration.ts — migration 0089).
 *
 * setupGuardRedirect is the pure core of the dashboard guard: it decides
 * whether a /app load is redirected to the one-time welcome-back
 * interstitial, the method picker, or nowhere. Pins:
 *   • coach/admin roles are never redirected (they don't budget)
 *   • an active setup row (complete OR in progress) never redirects —
 *     in-progress keeps the Sprint-5 "Setup in progress" dashboard card
 *   • no row + never prompted → /app/welcome-back (shown at most once)
 *   • no row + already prompted → /app/onboarding/method
 *
 * The db helpers are pinned on their idempotency predicates: prompting only
 * stamps a NULL setup_prompted_at, and completion stamping is a no-op for
 * users who never came through the migration path.
 */

import {
  dbMarkSetupPrompted,
  dbMarkMigrationSetupCompleted,
  setupGuardRedirect,
} from "@/lib/budget-methods/migration";
import type { D1Queryable } from "@/lib/db/server-session";

describe("setupGuardRedirect", () => {
  it("sends a never-prompted consumer without a setup row to the interstitial", () => {
    expect(
      setupGuardRedirect({ role: null, hasActiveSetup: false, setupPromptedAt: null }),
    ).toBe("/app/welcome-back");
  });

  it("sends an already-prompted consumer without a setup row to the method picker", () => {
    expect(
      setupGuardRedirect({
        role: null,
        hasActiveSetup: false,
        setupPromptedAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("/app/onboarding/method");
  });

  it("never redirects when an active setup row exists (in progress or complete)", () => {
    expect(
      setupGuardRedirect({ role: null, hasActiveSetup: true, setupPromptedAt: null }),
    ).toBeNull();
    expect(
      setupGuardRedirect({
        role: null,
        hasActiveSetup: true,
        setupPromptedAt: "2026-06-11T00:00:00Z",
      }),
    ).toBeNull();
  });

  it("never redirects coach or admin roles", () => {
    expect(
      setupGuardRedirect({ role: "coach", hasActiveSetup: false, setupPromptedAt: null }),
    ).toBeNull();
    expect(
      setupGuardRedirect({ role: "admin", hasActiveSetup: false, setupPromptedAt: null }),
    ).toBeNull();
  });

  it("treats unknown role strings as consumers (fail toward setup, not a broken dashboard)", () => {
    expect(
      setupGuardRedirect({ role: "consumer", hasActiveSetup: false, setupPromptedAt: null }),
    ).toBe("/app/welcome-back");
  });
});

/** Minimal D1 stub: records the SQL + binds and returns a canned changes
 *  count, mirroring how the helpers read `meta.changes`. */
function d1Stub(changes: number) {
  const calls: Array<{ sql: string; binds: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          calls.push({ sql, binds });
          return {
            run: async () => ({ meta: { changes } }),
            first: async () => null,
          };
        },
      };
    },
  } as unknown as D1Queryable;
  return { db, calls };
}

describe("dbMarkSetupPrompted", () => {
  it("stamps only a NULL setup_prompted_at and reports whether it wrote", async () => {
    const { db, calls } = d1Stub(1);
    await expect(dbMarkSetupPrompted(db, "user-1")).resolves.toBe(true);
    expect(calls[0]!.sql).toContain("setup_prompted_at IS NULL");
    expect(calls[0]!.binds).toEqual(["user-1"]);

    const repeat = d1Stub(0);
    await expect(dbMarkSetupPrompted(repeat.db, "user-1")).resolves.toBe(false);
  });
});

describe("dbMarkMigrationSetupCompleted", () => {
  it("stamps only prompted, not-yet-stamped users (no-op for normal onboarding)", async () => {
    const { db, calls } = d1Stub(1);
    await expect(dbMarkMigrationSetupCompleted(db, "user-1")).resolves.toBe(true);
    expect(calls[0]!.sql).toContain("setup_prompted_at IS NOT NULL");
    expect(calls[0]!.sql).toContain("setup_completed_migration = 0");

    const unprompted = d1Stub(0);
    await expect(dbMarkMigrationSetupCompleted(unprompted.db, "user-1")).resolves.toBe(false);
  });
});

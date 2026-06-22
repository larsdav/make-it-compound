/**
 * Re-onboard stickiness contract (lib/budget-methods/structure-reconcile.ts).
 *
 * Regression for the 2026-06-22 incident: leaving a method and returning used
 * to delete+re-insert the structure with fresh ids, which orphaned every
 * mapping rule / category link (their target_id pointed at the now-deleted
 * bucket) so the lazy mapper discarded all learned rules and re-guessed (gas →
 * Entertainment). The fix reuses an existing row's id when the incoming name
 * matches — these tests pin that "same name → same id" guarantee and the
 * orphan-prune SQL.
 */

import {
  planStructureReconcile,
  pruneOrphanMappingTargetsStmts,
  type ExistingRow,
} from "@/lib/budget-methods/structure-reconcile";
import type { D1Queryable } from "@/lib/db/server-session";

/** Deterministic id minter so "new" ids are distinguishable + stable. */
function minter() {
  let n = 0;
  return () => `new-${++n}`;
}

describe("planStructureReconcile", () => {
  it("reuses the existing id for a same-named row (the core stick guarantee)", () => {
    const existing: ExistingRow[] = [
      { id: "env-gas", name: "Gasoline" },
      { id: "env-elec", name: "Electricity" },
    ];
    const plan = planStructureReconcile(existing, ["Gasoline", "Electricity"], minter());
    expect(plan.assignedIds).toEqual(["env-gas", "env-elec"]);
    expect(plan.reusedIds).toEqual(["env-gas", "env-elec"]);
    expect(plan.removedIds).toEqual([]);
  });

  it("OLD behavior would have minted new ids — this is what broke rules/links", () => {
    // Documents the regression: if we did NOT reuse, every id changes and any
    // rule/link keyed to env-gas/env-elec is orphaned. The fix prevents this.
    const existing: ExistingRow[] = [{ id: "env-gas", name: "Gasoline" }];
    const plan = planStructureReconcile(existing, ["Gasoline"], minter());
    expect(plan.assignedIds[0]).toBe("env-gas"); // NOT "new-1"
  });

  it("matches names case- and whitespace-insensitively", () => {
    const existing: ExistingRow[] = [{ id: "env-gas", name: "Gasoline" }];
    const plan = planStructureReconcile(existing, ["  gasoline "], minter());
    expect(plan.assignedIds).toEqual(["env-gas"]);
    expect(plan.removedIds).toEqual([]);
  });

  it("mints a fresh id for a genuinely new name and reports removed ones", () => {
    const existing: ExistingRow[] = [
      { id: "env-gas", name: "Gasoline" },
      { id: "env-fun", name: "Entertainment" },
    ];
    const plan = planStructureReconcile(existing, ["Gasoline", "Travel"], minter());
    expect(plan.assignedIds).toEqual(["env-gas", "new-1"]);
    expect(plan.reusedIds).toEqual(["env-gas"]);
    expect(plan.removedIds).toEqual(["env-fun"]); // Entertainment dropped
  });

  it("prefers a live row over a soft-deleted duplicate of the same name", () => {
    const existing: ExistingRow[] = [
      { id: "env-old", name: "Gasoline", deletedAt: "2026-06-01T00:00:00Z" },
      { id: "env-live", name: "Gasoline", deletedAt: null },
    ];
    const plan = planStructureReconcile(existing, ["Gasoline"], minter());
    expect(plan.assignedIds).toEqual(["env-live"]);
    expect(plan.removedIds).toEqual(["env-old"]); // stale dup swept
  });

  it("consumes each existing id once so duplicate incoming names don't collide", () => {
    const existing: ExistingRow[] = [{ id: "env-gas", name: "Gasoline" }];
    const plan = planStructureReconcile(existing, ["Gasoline", "Gasoline"], minter());
    expect(plan.assignedIds).toEqual(["env-gas", "new-1"]);
  });

  it("first-time onboarding (no existing rows) is a plain insert", () => {
    const plan = planStructureReconcile([], ["Gasoline", "Groceries"], minter());
    expect(plan.assignedIds).toEqual(["new-1", "new-2"]);
    expect(plan.reusedIds).toEqual([]);
    expect(plan.removedIds).toEqual([]);
  });
});

describe("pruneOrphanMappingTargetsStmts", () => {
  interface Captured { sql: string; binds: unknown[] }

  function captureDb(): { db: D1Queryable; calls: Captured[] } {
    const calls: Captured[] = [];
    const db = {
      prepare(sql: string) {
        const entry: Captured = { sql, binds: [] };
        return {
          bind(...args: unknown[]) {
            entry.binds = args;
            calls.push(entry);
            return entry as unknown;
          },
        } as unknown as ReturnType<D1Queryable["prepare"]>;
      },
      batch: async () => [],
    } as unknown as D1Queryable;
    return { db, calls };
  }

  it("deletes rules + links whose target is NOT in the kept set", () => {
    const { db, calls } = captureDb();
    pruneOrphanMappingTargetsStmts(db, "user-1", "envelope", ["env-a", "env-b"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.sql).toContain("DELETE FROM method_mapping_rules");
    expect(calls[0]!.sql).toContain("target_id NOT IN (?,?)");
    expect(calls[0]!.binds).toEqual(["user-1", "envelope", "env-a", "env-b"]);
    expect(calls[1]!.sql).toContain("DELETE FROM method_category_links");
    expect(calls[1]!.binds).toEqual(["user-1", "envelope", "env-a", "env-b"]);
  });

  it("with no kept targets, sweeps every rule + link for the method", () => {
    const { db, calls } = captureDb();
    pruneOrphanMappingTargetsStmts(db, "user-1", "zero_based", []);
    expect(calls[0]!.sql).not.toContain("NOT IN");
    expect(calls[0]!.binds).toEqual(["user-1", "zero_based"]);
  });
});

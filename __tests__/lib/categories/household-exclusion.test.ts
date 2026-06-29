/**
 * cashflowExclusionClauseForUsers / budgetSpendExclusionClauseForUsers
 * (lib/categories/system) — the CANONICAL helpers for building a transfer/
 * reward exclusion clause for a HOUSEHOLD-scoped aggregation in one call.
 * They exist so callers stop pairing a `WHERE user_id IN (scope.userIds)` sum
 * with the single-user `getTransferCategoryIds(userId)` — the 2026-06-28
 * household double-count bug. These pin: the category lookup spans every listed
 * member, and the clause shape matches transfer/budget-spend exclusion.
 */

import { createMockEnv, type MockD1 } from "../../../__mocks__/cfEnvMock";
import {
  cashflowExclusionClauseForUsers,
  budgetSpendExclusionClauseForUsers,
} from "@/lib/categories/system";

describe("cashflowExclusionClauseForUsers", () => {
  it("excludes the UNION of every household member's transfer+reward categories", async () => {
    const env = createMockEnv();
    const core = env.DB_CORE as unknown as MockD1;
    core._stmt.all.mockResolvedValue({
      results: [{ id: "cat-xfer" }, { id: "cat-reward" }], meta: {}, success: true,
    });

    const xSc = await cashflowExclusionClauseForUsers(["owner", "partner"], env as never);
    expect(xSc.sql).toContain("category_id NOT IN (?,?)");
    expect(xSc.binds).toEqual(["cat-xfer", "cat-reward"]);

    // The category lookup spans BOTH members (the whole point — a single-user
    // lookup is the bug this helper prevents).
    const lookupBinds = core._stmt.bind.mock.calls.flat();
    expect(lookupBinds).toContain("owner");
    expect(lookupBinds).toContain("partner");
  });

  it("returns an empty clause when there are no users / no excluded categories", async () => {
    const env = createMockEnv();
    const empty = await cashflowExclusionClauseForUsers([], env as never);
    expect(empty.sql).toBe("");
    expect(empty.binds).toEqual([]);
  });
});

describe("budgetSpendExclusionClauseForUsers", () => {
  it("additionally drops user-flagged one-offs (excluded_from_rate = 0)", async () => {
    const env = createMockEnv();
    const core = env.DB_CORE as unknown as MockD1;
    core._stmt.all.mockResolvedValue({ results: [{ id: "cat-xfer" }], meta: {}, success: true });

    const xSc = await budgetSpendExclusionClauseForUsers(["u"], env as never);
    expect(xSc.sql).toContain("category_id NOT IN (?)");
    expect(xSc.sql).toContain("excluded_from_rate = 0");
    expect(xSc.binds).toEqual(["cat-xfer"]);
  });
});

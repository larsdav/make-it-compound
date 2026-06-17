/**
 * revokeOrphanedPlaidItems — regression guard for the 2026-06-17 incident where
 * resolving an orphaned item in /admin/orphaned-items disconnected the user's
 * healthy, still-syncing banks.
 *
 *   1. The item SELECT is scoped to the unresolved orphan set (joins
 *      plaid_orphaned_items / resolved_at IS NULL) and binds userId x3 — so a
 *      refactor back to "revoke every item" is caught.
 *   2. Only the items that come back (the orphans) are revoked at Plaid and
 *      flipped to 'disconnected'. Healthy items are never touched.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const itemRemoveMock = jest.fn().mockResolvedValue({ data: {} });
jest.mock("@/lib/plaid", () => ({
  createPlaidClient:  () => ({ itemRemove: itemRemoveMock }),
  callPlaid:          (fn: () => unknown) => fn(),
  classifyPlaidError: () => ({ category: "unknown", errorCode: "BOOM" }),
}));

jest.mock("@/lib/encryption", () => ({
  decryptStoredPlaidAccessToken: () => "access-token",
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

const USER  = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORPHAN = "11111111-1111-4111-8111-111111111111";

let selectSql = "";
let selectBinds: unknown[] = [];
const updateCalls: { sql: string; binds: unknown[] }[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  selectSql = "";
  selectBinds = [];
  updateCalls.length = 0;

  env.DB_CORE.prepare.mockImplementation((sql: string) => ({
    bind: (...binds: unknown[]) => ({
      // The orphan-scoped item SELECT returns ONLY the orphaned item — the
      // mock stands in for the WHERE filter, so a healthy item never appears.
      all: async () => {
        if (/FROM plaid_items/.test(sql)) {
          selectSql = sql;
          selectBinds = binds;
          return { results: [{ id: ORPHAN, item_id: "plaid-orphan", access_token_encrypted: "enc:tok" }] };
        }
        return { results: [] };
      },
      run: async () => {
        if (/UPDATE plaid_items/.test(sql)) updateCalls.push({ sql, binds });
        return { success: true, meta: { changes: 1 } };
      },
    }),
  }));
});

it("scopes the item query to the unresolved orphan set and binds userId x3", async () => {
  const { revokeOrphanedPlaidItems } = await import("@/lib/plaid/revoke");
  await revokeOrphanedPlaidItems(USER, "admin_orphan_cleanup");

  expect(selectSql).toMatch(/plaid_orphaned_items/);
  expect(selectSql).toMatch(/resolved_at IS NULL/);
  expect(selectBinds).toEqual([USER, USER, USER]);
});

it("revokes and disconnects only the orphaned items", async () => {
  const { revokeOrphanedPlaidItems } = await import("@/lib/plaid/revoke");
  const result = await revokeOrphanedPlaidItems(USER, "admin_orphan_cleanup");

  expect(itemRemoveMock).toHaveBeenCalledTimes(1);
  expect(updateCalls).toHaveLength(1);
  expect(updateCalls[0]!.binds).toEqual([ORPHAN]);
  expect(result).toEqual({ attempted: 1, revoked: 1, failed: 0, skippedDev: 0 });
});

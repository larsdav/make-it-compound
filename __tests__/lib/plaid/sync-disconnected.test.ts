/**
 * Regression: a DISCONNECTED Plaid Item must never sync.
 *
 * Bug (2026-06-22): after a user disconnected a bank, Plaid kept delivering
 * already-queued TRANSACTIONS webhooks for a few minutes. Each one ran a sync
 * whose status write was `UPDATE plaid_items SET status='active' WHERE
 * item_id=?` with no guard — flipping the row back to 'active' AND re-ingesting
 * the transactions the user had removed. The disconnect "didn't stick" and the
 * accounts reappeared on the accounts page (which hides only disconnected
 * items). SoFi happened to escape because its /item/remove succeeded (no
 * further webhooks); USAA kept getting events.
 *
 * Fix: every sync entry early-outs to a no-op when the loaded item is
 * disconnected, and the status writes carry `AND status != 'disconnected'`.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const transactionsGet  = jest.fn();
const transactionsSync = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient:  () => ({ transactionsGet, transactionsSync }),
  callPlaid:          async (fn: () => Promise<unknown>) => fn(),
  classifyPlaidError: (err: unknown) => {
    const e = err as { response?: { data?: { error_code?: string } } };
    return { errorCode: e?.response?.data?.error_code, category: "other", userMessage: "x" };
  },
}));
jest.mock("@/lib/encryption", () => ({
  decryptStoredPlaidAccessToken: (s: string) => `decrypted:${s}`,
}));
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { initialSync, incrementalSync, syncOnePage } from "@/lib/plaid/sync";

/** A disconnected item row, as loadItem's SELECT returns it. */
function disconnectedItemRow() {
  return {
    id:                     "item-pk",
    user_id:                "user-1",
    item_id:                "plaid-item-1",
    access_token_encrypted: "enc:v1:token",
    cursor:                 "cursor-123",
    status:                 "disconnected",
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_CORE.prepare.mockClear();
  env.DB_CORE._stmt.bind.mockClear();
  env.DB_CORE._stmt.first.mockReset().mockResolvedValue(disconnectedItemRow());
  env.DB_CORE._stmt.run.mockReset().mockResolvedValue({ success: true, meta: { changes: 0 } });
});

/** True if any prepared statement would set the item back to 'active'. */
function wroteActiveStatus(): boolean {
  return env.DB_CORE.prepare.mock.calls
    .map(([sql]: [string]) => sql)
    .some((sql) => /status\s*=\s*'active'/.test(sql));
}

describe("sync no-ops on a disconnected item", () => {
  it("incrementalSync returns zero stats, calls no Plaid API, writes no active status", async () => {
    const stats = await incrementalSync("plaid-item-1", env as never);
    expect(stats).toEqual({ added: 0, modified: 0, removed: 0 });
    expect(transactionsSync).not.toHaveBeenCalled();
    expect(wroteActiveStatus()).toBe(false);
  });

  it("initialSync returns zero stats, calls no Plaid API, writes no active status", async () => {
    const stats = await initialSync("plaid-item-1", env as never);
    expect(stats).toEqual({ added: 0, modified: 0, removed: 0 });
    expect(transactionsGet).not.toHaveBeenCalled();
    expect(wroteActiveStatus()).toBe(false);
  });

  it("syncOnePage returns a done outcome without paging Plaid", async () => {
    const outcome = await syncOnePage("plaid-item-1", { mode: "incremental", cursor: "cursor-123", offset: 0 }, env as never);
    expect(outcome.done).toBe(true);
    expect(outcome.added).toBe(0);
    expect(transactionsSync).not.toHaveBeenCalled();
    expect(transactionsGet).not.toHaveBeenCalled();
    expect(wroteActiveStatus()).toBe(false);
  });
});

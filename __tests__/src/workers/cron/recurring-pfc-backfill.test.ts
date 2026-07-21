/**
 * Tests for src/workers/cron/recurring-pfc-backfill.ts.
 *
 * Contracts:
 *   - walks plaid_items (status != 'disconnected') in item_id order, calling
 *     syncRecurringStreams per item — this is what backfills the new
 *     pfc_confidence/is_user_modified/last_user_modified_at columns.
 *   - a per-item failure is caught, counted, and does NOT stop the walk.
 *   - the cursor advances past every attempted item (success or failure).
 *   - once every item is walked, sets the completion flag; a later call is a
 *     pure no-op (no DB read, no Plaid calls).
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const mockSync = jest.fn();
jest.mock("@/lib/plaid/recurring", () => ({
  syncRecurringStreams: (...args: unknown[]) => mockSync(...args),
}));

jest.mock("@/lib/plaid", () => ({
  classifyPlaidError: () => ({ category: "unknown", errorCode: "TEST_ERROR", userMessage: "failed" }),
}));

import { runRecurringPfcBackfillSlice } from "@/src/workers/cron/recurring-pfc-backfill";

const env = createMockEnv();

function mockItemRows(rows: { item_id: string }[][]) {
  const stmt = env.DB_CORE._stmt;
  let call = 0;
  stmt.all.mockImplementation(async () => ({ results: call < rows.length ? rows[call++] : [] }));
}

/** get(COMPLETE_KEY) and get(CURSOR_KEY) must resolve independently — a
 *  single blanket mockResolvedValue would make a truthy cursor also look
 *  "complete". Default: nothing set (fresh run). */
function mockKvState(overrides: { complete?: string; cursor?: string } = {}) {
  env.KV_CACHE.get.mockImplementation(async (key: string) => {
    if (key === "recurring_pfc_backfill_complete") return overrides.complete ?? null;
    if (key === "recurring_pfc_backfill_cursor") return overrides.cursor ?? null;
    return null;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSync.mockResolvedValue({ upserted: 1, tombstoned: 0 });
  mockKvState();
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.delete.mockResolvedValue(undefined);
});

describe("runRecurringPfcBackfillSlice", () => {
  it("no-ops immediately when already complete", async () => {
    mockKvState({ complete: "1" });
    const result = await runRecurringPfcBackfillSlice(env as never, 200);
    expect(result).toEqual({ complete: true, processed: 0, failed: 0 });
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
    expect(mockSync).not.toHaveBeenCalled();
  });

  it("syncs every item in a page and advances the cursor to the last item_id", async () => {
    mockItemRows([
      [{ item_id: "item-1" }, { item_id: "item-2" }],
      [], // page 2: empty → complete
    ]);

    const result = await runRecurringPfcBackfillSlice(env as never, 200);

    expect(mockSync).toHaveBeenCalledTimes(2);
    expect(mockSync).toHaveBeenNthCalledWith(1, "item-1", env);
    expect(mockSync).toHaveBeenNthCalledWith(2, "item-2", env);
    expect(result).toEqual({ complete: true, processed: 2, failed: 0 });
    expect(env.KV_CACHE.put).toHaveBeenCalledWith("recurring_pfc_backfill_complete", "1");
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith("recurring_pfc_backfill_cursor");
  });

  it("continues past a failing item, counts it, and still advances the cursor over it", async () => {
    mockItemRows([[{ item_id: "item-1" }, { item_id: "item-2" }]]);
    mockSync
      .mockRejectedValueOnce(new Error("plaid down"))
      .mockResolvedValueOnce({ upserted: 1, tombstoned: 0 });

    const result = await runRecurringPfcBackfillSlice(env as never, 2);

    expect(mockSync).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ complete: false, processed: 2, failed: 1 });
    expect(env.KV_CACHE.put).toHaveBeenCalledWith("recurring_pfc_backfill_cursor", "item-2");
  });

  it("persists a partial-page cursor without marking complete when budget runs out mid-walk", async () => {
    mockItemRows([[{ item_id: "item-1" }]]);

    const result = await runRecurringPfcBackfillSlice(env as never, 1);

    expect(result).toEqual({ complete: false, processed: 1, failed: 0 });
    expect(env.KV_CACHE.put).toHaveBeenCalledWith("recurring_pfc_backfill_cursor", "item-1");
    expect(env.KV_CACHE.put).not.toHaveBeenCalledWith("recurring_pfc_backfill_complete", "1");
  });

  it("resumes from the stored cursor on the next call", async () => {
    mockKvState({ cursor: "item-2" });
    mockItemRows([[{ item_id: "item-3" }]]);

    await runRecurringPfcBackfillSlice(env as never, 1);

    const stmt = env.DB_CORE._stmt;
    expect(stmt.bind).toHaveBeenCalledWith("item-2", 1);
  });
});

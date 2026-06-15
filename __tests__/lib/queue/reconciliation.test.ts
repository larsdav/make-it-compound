/**
 * Tests for lib/queue/reconciliation.ts.
 *
 * Three independent passes, each driven by a separate D1 .all() call:
 *   • stale items     → DB_CORE  SELECT FROM plaid_items
 *   • stuck jobs      → DB_CORE  SELECT FROM transactions_sync_queue
 *   • stuck events    → DB_AUDIT SELECT FROM webhook_events
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockEnqueueSync = jest.fn();
const mockFailJob     = jest.fn();
jest.mock("@/lib/queue/sync-queue", () => ({
  enqueueSync: (...args: unknown[]) => mockEnqueueSync(...args),
  failJob:     (...args: unknown[]) => mockFailJob(...args),
}));

const mockTrackedSend = jest.fn();
jest.mock("@/lib/email", () => ({
  trackedSend: (...args: unknown[]) => mockTrackedSend(...args),
}));

import { runReconciliation } from "@/lib/queue/reconciliation";

type Rows = unknown[];

let coreRows: Rows[] = [];
let auditRows: Rows[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  coreRows  = [];
  auditRows = [];
  delete (env as Record<string, unknown>).PLAID_ENV;

  env.DB_CORE._stmt.all.mockImplementation(async () => ({
    results: coreRows.shift() ?? [],
    meta: {},
    success: true,
  }));
  env.DB_AUDIT._stmt.all.mockImplementation(async () => ({
    results: auditRows.shift() ?? [],
    meta: {},
    success: true,
  }));
});

describe("runReconciliation", () => {
  it("returns all-zero counters when nothing is stale or stuck", async () => {
    coreRows  = [[], []];
    auditRows = [[]];
    const result = await runReconciliation();
    expect(result.staleItemsEnqueued).toBe(0);
    expect(result.stuckJobsReset).toBe(0);
    expect(result.stuckEventsReenqueued).toBe(0);
  });

  it("enqueues each stale Plaid item once", async () => {
    coreRows = [
      [
        { item_id: "p1", user_id: "u1", last_synced_at: null },
        { item_id: "p2", user_id: "u2", last_synced_at: "2020-01-01T00:00:00Z" },
      ],
      [], // no stuck jobs
    ];
    auditRows = [[]];
    mockEnqueueSync.mockResolvedValue({ enqueued: true, jobId: "job" });

    const result = await runReconciliation();
    expect(result.staleItemsEnqueued).toBe(2);
    expect(mockEnqueueSync).toHaveBeenCalledTimes(2);
    expect(mockEnqueueSync).toHaveBeenCalledWith(expect.objectContaining({
      plaidItemId: "p1",
      trigger:     "reconciliation",
    }));
  });

  it("only counts items where enqueueSync actually enqueued", async () => {
    coreRows = [
      [{ item_id: "p1", user_id: "u1", last_synced_at: null }],
      [],
    ];
    auditRows = [[]];
    mockEnqueueSync.mockResolvedValueOnce({ enqueued: false, jobId: "existing" });

    const result = await runReconciliation();
    expect(result.staleItemsEnqueued).toBe(0);
  });

  it("resets each stuck processing job", async () => {
    coreRows = [
      [],
      [{ id: "stuck-1" }, { id: "stuck-2" }],
    ];
    auditRows = [[]];
    mockFailJob.mockResolvedValue(1);

    const result = await runReconciliation();
    expect(result.stuckJobsReset).toBe(2);
    expect(mockFailJob).toHaveBeenCalledWith("stuck-1", expect.stringContaining("stuck"));
  });

  it("re-enqueues stuck webhook events that have an item_id", async () => {
    coreRows = [[], []];
    auditRows = [
      [
        { id: "evt-1", item_id: "p1" },
        { id: "evt-3", item_id: "p3" },
      ],
    ];
    mockEnqueueSync.mockResolvedValue({ enqueued: true, jobId: "job" });

    const result = await runReconciliation();
    expect(result.stuckEventsReenqueued).toBe(2);
    expect(mockEnqueueSync).toHaveBeenCalledTimes(2);
  });

  describe("Plaid webhook silence alert", () => {
    // Simulate the silence condition: active non-demo items + a last webhook
    // far past the threshold. `.first()` is used for both lookups (not `.all`).
    function armSilence() {
      env.DB_CORE._stmt.first.mockResolvedValue({ n: 3 }); // active items
      env.DB_AUDIT._stmt.first.mockResolvedValue({
        received_at: "2020-01-01T00:00:00Z", // ancient → well past threshold
      });
    }

    it("does NOT alert when PLAID_ENV is not production (e.g. dev sandbox)", async () => {
      (env as Record<string, unknown>).PLAID_ENV = "sandbox";
      armSilence();

      const result = await runReconciliation();
      expect(result.webhookSilenceAlerted).toBe(false);
      expect(mockTrackedSend).not.toHaveBeenCalled();
    });

    it("alerts when PLAID_ENV is production and webhooks have gone silent", async () => {
      (env as Record<string, unknown>).PLAID_ENV = "production";
      (env as Record<string, unknown>).ADMIN_ALERT_EMAIL = "ops@test.com";
      armSilence();
      mockTrackedSend.mockResolvedValue(undefined);

      const result = await runReconciliation();
      expect(result.webhookSilenceAlerted).toBe(true);
      expect(mockTrackedSend).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * Tests for lib/queue/worker.ts against D1.
 *
 * The worker orchestrates claim → runPlaidSync → terminal-state. We mock the
 * queue helpers, webhook-event helpers, plaid sync, and dead-letter mover.
 * runPlaidSync itself reads the cursor from DB_CORE — drive that via the env
 * mock.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockClaimNext          = jest.fn<any, any[]>();
const mockCompleteJob        = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockFailJob            = jest.fn<Promise<number>, any[]>();
const mockReschedule         = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockMarkJobDead        = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockSkipJob            = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockMarkEventProcessed = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockMarkEventFailed    = jest.fn<Promise<number>, any[]>();
const mockGetWebhookEvent    = jest.fn<any, any[]>();
const mockMoveToDeadLetter   = jest.fn<Promise<{ failedWebhookId: string }>, any[]>(async () => ({ failedWebhookId: "fw-1" }));

jest.mock("@/lib/queue/sync-queue", () => ({
  claimNextJob:      (...args: any[]) => mockClaimNext(...args),
  completeJob:       (...args: any[]) => mockCompleteJob(...args),
  failJob:           (...args: any[]) => mockFailJob(...args),
  rescheduleJob:     (...args: any[]) => mockReschedule(...args),
  markJobDeadLetter: (...args: any[]) => mockMarkJobDead(...args),
  skipJob:           (...args: any[]) => mockSkipJob(...args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn(async () => undefined),
}));

const mockMarkEventProcessing = jest.fn<Promise<void>, any[]>(async () => undefined);

jest.mock("@/lib/queue/webhook-events", () => ({
  markEventProcessing: (...args: any[]) => mockMarkEventProcessing(...args),
  markEventProcessed:  (...args: any[]) => mockMarkEventProcessed(...args),
  markEventFailed:     (...args: any[]) => mockMarkEventFailed(...args),
  getWebhookEvent:     (...args: any[]) => mockGetWebhookEvent(...args),
}));

jest.mock("@/lib/queue/dead-letter", () => ({
  moveToDeadLetter:     (...args: any[]) => mockMoveToDeadLetter(...args),
  MAX_WEBHOOK_ATTEMPTS: 3,
}));

jest.mock("@/lib/notifications", () => ({
  notify: jest.fn(async () => "n1"),
}));

const mockInitialSync     = jest.fn<Promise<{ added: number; modified: number; removed: number }>, any[]>(async () => ({ added: 0, modified: 0, removed: 0 }));
const mockIncrementalSync = jest.fn<Promise<{ added: number; modified: number; removed: number }>, any[]>(async () => ({ added: 0, modified: 0, removed: 0 }));
jest.mock("@/lib/plaid/sync", () => ({
  initialSync:     (...args: any[]) => mockInitialSync(...args),
  incrementalSync: (...args: any[]) => mockIncrementalSync(...args),
}));

import { processQueue, MAX_JOB_ATTEMPTS } from "@/lib/queue/worker";

beforeEach(() => {
  jest.clearAllMocks();
  // Default: the plaid_items cursor lookup returns a row so runPlaidSync proceeds.
  env.DB_CORE._stmt.first.mockResolvedValue({ cursor: "abc" });
});

function makeJob(overrides: Partial<{ id: string; plaid_item_id: string; webhook_event_id: string | null; user_id: string | null }> = {}) {
  return {
    id:               overrides.id               ?? "job-1",
    plaid_item_id:    overrides.plaid_item_id    ?? "plaid-item-1",
    user_id:          overrides.user_id          ?? null,
    trigger:          "webhook" as const,
    webhook_event_id: overrides.webhook_event_id ?? null,
    status:           "processing" as const,
    scheduled_at:     new Date().toISOString(),
    started_at:       new Date().toISOString(),
    completed_at:     null,
    attempts:         1,
    last_error:       null,
    cursor_before:    null,
    cursor_after:     null,
    stats:            null,
    created_at:       new Date().toISOString(),
    updated_at:       new Date().toISOString(),
  };
}

describe("processQueue — happy path", () => {
  it("returns 0 drained when no jobs are pending", async () => {
    mockClaimNext.mockResolvedValueOnce(null);
    const result = await processQueue(5);
    expect(result.drained).toBe(0);
    expect(result.emptyClaims).toBe(1);
  });

  it("completes a job that returns successfully", async () => {
    mockClaimNext
      .mockResolvedValueOnce(makeJob())
      .mockResolvedValueOnce(null);
    const result = await processQueue(5);
    expect(result.drained).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(mockCompleteJob).toHaveBeenCalledWith(
      "job-1",
      expect.objectContaining({ stats: expect.objectContaining({ added: 0 }) }),
    );
  });

  it("cascades success to webhook_events when the job has one", async () => {
    mockClaimNext
      .mockResolvedValueOnce(makeJob({ webhook_event_id: "evt-99" }))
      .mockResolvedValueOnce(null);
    await processQueue(5);
    expect(mockMarkEventProcessed).toHaveBeenCalledWith("evt-99");
  });

  it("drains multiple jobs up to maxJobs", async () => {
    mockClaimNext
      .mockResolvedValueOnce(makeJob({ id: "j1" }))
      .mockResolvedValueOnce(makeJob({ id: "j2" }))
      .mockResolvedValueOnce(makeJob({ id: "j3" }))
      .mockResolvedValueOnce(null);
    const result = await processQueue(10);
    expect(result.drained).toBe(3);
    expect(result.succeeded).toBe(3);
  });

  it("respects the maxJobs cap", async () => {
    mockClaimNext.mockResolvedValue(makeJob());
    const result = await processQueue(2);
    expect(result.drained).toBe(2);
    expect(mockClaimNext).toHaveBeenCalledTimes(2);
  });
});

describe("processQueue — orphaned item skip", () => {
  it("skips (does not fail) a job whose plaid_items row is missing", async () => {
    // The precheck SELECT on plaid_items is the first `.first()` call in
    // processOneJob — return null to simulate an orphaned Item at Plaid.
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    mockClaimNext
      .mockResolvedValueOnce(makeJob({ plaid_item_id: "orphan-item" }))
      .mockResolvedValueOnce(null);

    const result = await processQueue(5);

    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.deadLettered).toBe(0);
    expect(mockSkipJob).toHaveBeenCalledWith("job-1", expect.stringContaining("not found"));
    expect(mockIncrementalSync).not.toHaveBeenCalled();
    expect(mockInitialSync).not.toHaveBeenCalled();
    expect(mockFailJob).not.toHaveBeenCalled();
    expect(mockMarkJobDead).not.toHaveBeenCalled();
  });

  it("resolves the originating webhook_event when skipping a missing item", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    mockClaimNext
      .mockResolvedValueOnce(makeJob({ plaid_item_id: "orphan-item", webhook_event_id: "evt-orphan" }))
      .mockResolvedValueOnce(null);

    await processQueue(5);

    expect(mockMarkEventProcessed).toHaveBeenCalledWith("evt-orphan");
    expect(mockMoveToDeadLetter).not.toHaveBeenCalled();
  });
});

describe("processQueue — failure path", () => {
  it("reschedules when the job has retries left", async () => {
    mockIncrementalSync.mockRejectedValueOnce(new Error("Plaid 500"));
    mockClaimNext
      .mockResolvedValueOnce(makeJob())
      .mockResolvedValueOnce(null);
    mockFailJob.mockResolvedValueOnce(1);

    const result = await processQueue(5);

    expect(result.failed).toBe(1);
    expect(result.deadLettered).toBe(0);
    expect(mockReschedule).toHaveBeenCalledWith("job-1", 1);
    expect(mockMarkJobDead).not.toHaveBeenCalled();
  });

  it("dead-letters the job when attempts reach MAX_JOB_ATTEMPTS", async () => {
    mockIncrementalSync.mockRejectedValueOnce(new Error("Plaid down"));
    mockClaimNext
      .mockResolvedValueOnce(makeJob())
      .mockResolvedValueOnce(null);
    mockFailJob.mockResolvedValueOnce(MAX_JOB_ATTEMPTS);

    const result = await processQueue(5);

    expect(result.deadLettered).toBe(1);
    expect(mockMarkJobDead).toHaveBeenCalledWith("job-1");
    expect(mockReschedule).not.toHaveBeenCalled();
  });

  it("moves the webhook_event to dead-letter when its attempts hit the threshold", async () => {
    mockIncrementalSync.mockRejectedValueOnce(new Error("kaput"));
    mockClaimNext
      .mockResolvedValueOnce(makeJob({ webhook_event_id: "evt-99" }))
      .mockResolvedValueOnce(null);
    mockFailJob.mockResolvedValueOnce(1);
    mockMarkEventFailed.mockResolvedValueOnce(3);
    mockGetWebhookEvent.mockResolvedValueOnce({
      id:           "evt-99",
      source:       "plaid",
      payload_hash: "hash-x",
      raw_payload:  { foo: "bar" },
    });

    await processQueue(5);

    expect(mockMoveToDeadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId:     "evt-99",
        source:      "plaid",
        payloadHash: "hash-x",
        attempts:    3,
        lastError:   "kaput",
      }),
    );
  });
});

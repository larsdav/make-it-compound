/**
 * Tests for lib/queue/worker.ts — claim → process → terminal-state loop.
 *
 * We mock the queue helpers and the runPlaidSync stub, then assert the
 * worker drives the right state transitions and dead-letters at the
 * configured threshold.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockClaimNext          = jest.fn<any, any[]>();
const mockCompleteJob        = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockFailJob            = jest.fn<Promise<number>, any[]>();
const mockReschedule         = jest.fn<Promise<void>, any[]>(async () => undefined);
const mockMarkJobDead        = jest.fn<Promise<void>, any[]>(async () => undefined);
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
}));

jest.mock("@/lib/queue/webhook-events", () => ({
  markEventProcessed: (...args: any[]) => mockMarkEventProcessed(...args),
  markEventFailed:    (...args: any[]) => mockMarkEventFailed(...args),
  getWebhookEvent:    (...args: any[]) => mockGetWebhookEvent(...args),
}));

jest.mock("@/lib/queue/dead-letter", () => ({
  moveToDeadLetter:     (...args: any[]) => mockMoveToDeadLetter(...args),
  MAX_WEBHOOK_ATTEMPTS: 3,
}));

// Mock createAdminClient since runPlaidSync (the stub) touches plaid_items.
type AdminMock = ReturnType<typeof jest.fn>;
const mockFrom: AdminMock = jest.fn(() => ({
  select: jest.fn(() => ({ eq: jest.fn(() => ({ maybeSingle: jest.fn(async () => ({ data: null, error: null })) })) })),
  update: jest.fn(() => ({ eq: jest.fn(async () => ({ data: null, error: null })) })),
}));
jest.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mockFrom }),
}));

import { processQueue, MAX_JOB_ATTEMPTS } from "@/lib/queue/worker";

beforeEach(() => jest.clearAllMocks());

function makeJob(overrides: Partial<{ id: string; plaid_item_id: string; webhook_event_id: string | null }> = {}) {
  return {
    id:               overrides.id               ?? "job-1",
    plaid_item_id:    overrides.plaid_item_id    ?? "plaid-item-1",
    user_id:          null,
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
    expect(result.failed).toBe(0);
    expect(result.deadLettered).toBe(0);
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

describe("processQueue — failure path", () => {
  it("reschedules when the job has retries left", async () => {
    // Make runPlaidSync throw by making the admin lookup throw.
    mockFrom.mockImplementationOnce(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.reject(new Error("Plaid 500")) }) }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    }));

    mockClaimNext
      .mockResolvedValueOnce(makeJob())
      .mockResolvedValueOnce(null);

    mockFailJob.mockResolvedValueOnce(1); // attempts: 1 of MAX_JOB_ATTEMPTS

    const result = await processQueue(5);

    expect(result.failed).toBe(1);
    expect(result.deadLettered).toBe(0);
    expect(mockReschedule).toHaveBeenCalledWith("job-1", 1);
    expect(mockMarkJobDead).not.toHaveBeenCalled();
  });

  it("dead-letters the job when attempts reach MAX_JOB_ATTEMPTS", async () => {
    mockFrom.mockImplementationOnce(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.reject(new Error("Plaid down")) }) }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    }));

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
    mockFrom.mockImplementationOnce(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.reject(new Error("kaput")) }) }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    }));

    mockClaimNext
      .mockResolvedValueOnce(makeJob({ webhook_event_id: "evt-99" }))
      .mockResolvedValueOnce(null);

    mockFailJob.mockResolvedValueOnce(1);
    mockMarkEventFailed.mockResolvedValueOnce(3); // hits MAX_WEBHOOK_ATTEMPTS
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
      })
    );
  });
});

/**
 * Tests for lib/queue/sync-queue.ts against D1.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Track every prepare(sql).bind(...) for assertions.
type Call = { sql: string; bindings: unknown[] };
let calls: Call[] = [];
let firstQueue: unknown[] = [];
let runQueue:   Array<{ success: true; meta: { changes: number } }> = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls = [];
  firstQueue = [];
  runQueue = [];

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.first.mockImplementation(async () => (firstQueue.length ? firstQueue.shift() : null));
  stmt.run.mockImplementation(async () => (runQueue.length ? runQueue.shift()! : { success: true, meta: { changes: 1 } }));
});

import {
  enqueueSync,
  claimNextJob,
  completeJob,
  failJob,
  rescheduleJob,
  markJobDeadLetter,
} from "@/lib/queue/sync-queue";

describe("enqueueSync", () => {
  it("inserts when no in-flight job exists", async () => {
    firstQueue = [null]; // coalesce lookup → no row
    const r = await enqueueSync({ plaidItemId: "plaid-item-1", trigger: "webhook" });
    expect(r.enqueued).toBe(true);
    expect(typeof r.jobId).toBe("string");
    const insert = calls.find((c) => c.sql.includes("INSERT INTO transactions_sync_queue"));
    expect(insert).toBeDefined();
  });

  it("coalesces when an in-flight webhook job exists", async () => {
    firstQueue = [{ id: "existing-job" }];
    const r = await enqueueSync({ plaidItemId: "plaid-item-1", trigger: "webhook" });
    expect(r.enqueued).toBe(false);
    expect(r.jobId).toBe("existing-job");
    expect(r.reason).toBe("already_queued");
    expect(calls.find((c) => c.sql.includes("INSERT INTO transactions_sync_queue"))).toBeUndefined();
  });

  it("does NOT coalesce for non-webhook triggers", async () => {
    const r = await enqueueSync({ plaidItemId: "plaid-item-1", trigger: "manual" });
    expect(r.enqueued).toBe(true);
    expect(calls.find((c) => c.sql.includes("SELECT id FROM transactions_sync_queue"))).toBeUndefined();
  });

  it("respects delaySeconds for scheduled_at", async () => {
    firstQueue = [null];
    const before = Date.now();
    await enqueueSync({ plaidItemId: "x", trigger: "manual", delaySeconds: 60 });
    const insert = calls.find((c) => c.sql.includes("INSERT INTO transactions_sync_queue"))!;
    const scheduledAt = insert.bindings[5] as string;
    expect(new Date(scheduledAt).getTime()).toBeGreaterThanOrEqual(before + 59_000);
  });

  it("throws when insert fails", async () => {
    env.DB_CORE._stmt.run.mockRejectedValueOnce(new Error("db down"));
    firstQueue = [null];
    await expect(
      enqueueSync({ plaidItemId: "x", trigger: "manual" }),
    ).rejects.toThrow(/db down/);
  });
});

describe("claimNextJob", () => {
  it("returns the hydrated job when a candidate is found and claim succeeds", async () => {
    firstQueue = [
      { id: "claimed" },                                                                                // candidate select
      { id: "claimed", plaid_item_id: "p1", status: "processing", trigger: "webhook", attempts: 1,
        scheduled_at: "2026-01-01", started_at: "2026-01-01", completed_at: null, last_error: null,
        cursor_before: null, cursor_after: null, stats: null, created_at: "2026-01-01", updated_at: "2026-01-01",
        user_id: null, webhook_event_id: null },
    ];
    runQueue = [{ success: true, meta: { changes: 1 } }];
    const job = await claimNextJob();
    expect(job?.id).toBe("claimed");
  });

  it("returns null when no candidate is ready", async () => {
    firstQueue = [null];
    const job = await claimNextJob();
    expect(job).toBeNull();
  });

  it("recurses when another worker beat us (claim update changes 0)", async () => {
    firstQueue = [
      { id: "candidate-1" }, // 1st candidate
      null,                  // 2nd candidate after recurse → bail
    ];
    runQueue = [{ success: true, meta: { changes: 0 } }]; // claim raced
    const job = await claimNextJob();
    expect(job).toBeNull();
  });
});

describe("completeJob", () => {
  it("updates with status=completed + stats + cursor_after", async () => {
    await completeJob("job-1", {
      cursorBefore: "c1",
      cursorAfter:  "c2",
      stats: { added: 5, modified: 0, removed: 0 },
    });
    const upd = calls.find((c) => c.sql.includes("status = 'completed'"))!;
    expect(upd.bindings).toEqual(expect.arrayContaining(["c2", "job-1"]));
  });
});

describe("failJob", () => {
  it("returns the attempts count and stores the error", async () => {
    firstQueue = [{ attempts: 2 }];
    const attempts = await failJob("job-1", "Plaid 500");
    expect(attempts).toBe(2);
    const upd = calls.find((c) => c.sql.includes("status = 'failed'"))!;
    expect(upd.bindings).toEqual(["Plaid 500", "job-1"]);
  });
});

describe("rescheduleJob", () => {
  it("sets status back to pending and pushes scheduled_at forward", async () => {
    const before = Date.now();
    await rescheduleJob("job-1", 1);
    const upd = calls.find((c) => c.sql.includes("status = 'pending'"))!;
    const scheduledAt = upd.bindings[0] as string;
    expect(new Date(scheduledAt).getTime()).toBeGreaterThan(before);
  });
});

describe("markJobDeadLetter", () => {
  it("sets status to dead_letter", async () => {
    await markJobDeadLetter("job-1");
    const upd = calls.find((c) => c.sql.includes("status = 'dead_letter'"))!;
    expect(upd.bindings).toEqual(["job-1"]);
  });
});

/**
 * Tests for the fanout producer helpers (src/workers/cron/fanout-producer.ts).
 *
 * These back the scaling fix that replaced the per-user crons' inline
 * BATCH=200 loops with full-coverage fan-out: scanAndEnqueue must page through
 * the ENTIRE eligible set and sendFanoutBatch must chunk at the 100-message
 * Queue.sendBatch cap.
 */

import { mockQueue } from "../../../__mocks__/cfEnvMock";
import { sendFanoutBatch, scanAndEnqueue } from "@/src/workers/cron/fanout-producer";
import type { FanoutQueueMessage } from "@/schemas/domain/fanout-queue";

function msg(userId: string): FanoutQueueMessage {
  return { kind: "mid_month_nudge", userId, runDate: "2026-06-03T00:00:00.000Z" };
}

describe("sendFanoutBatch", () => {
  it("chunks into 100-message sendBatch calls", async () => {
    const queue = mockQueue();
    const messages = Array.from({ length: 250 }, (_, i) => msg(`u${i}`));
    await sendFanoutBatch(queue as never, messages);

    expect(queue.sendBatch).toHaveBeenCalledTimes(3); // 100 + 100 + 50
    expect(queue.sendBatch.mock.calls[0][0]).toHaveLength(100);
    expect(queue.sendBatch.mock.calls[2][0]).toHaveLength(50);
    // Each entry is wrapped as { body }.
    expect(queue.sendBatch.mock.calls[0][0][0]).toEqual({ body: messages[0] });
  });

  it("no-ops on an empty list", async () => {
    const queue = mockQueue();
    await sendFanoutBatch(queue as never, []);
    expect(queue.sendBatch).not.toHaveBeenCalled();
  });
});

describe("scanAndEnqueue", () => {
  it("paginates until a short page and enqueues every id", async () => {
    const queue = mockQueue();
    // 2.5 pages of 1000: total 2500 eligible users across 3 nextPage calls.
    const pages = [
      Array.from({ length: 1000 }, (_, i) => `a${i}`),
      Array.from({ length: 1000 }, (_, i) => `b${i}`),
      Array.from({ length: 500 },  (_, i) => `c${i}`),
    ];
    const cursors: string[] = [];
    const nextPage = jest.fn(async (cursor: string) => {
      cursors.push(cursor);
      return pages.shift() ?? [];
    });

    const total = await scanAndEnqueue(queue as never, nextPage, msg, 1000);

    expect(total).toBe(2500);
    // 3 pages scanned, stops on the short (500) page without a 4th query.
    expect(nextPage).toHaveBeenCalledTimes(3);
    // Cursor advances to the last id of each full page.
    expect(cursors).toEqual(["", "a999", "b999"]);
  });

  it("handles an exactly-full final page by scanning one more (empty) page", async () => {
    const queue = mockQueue();
    const pages = [
      Array.from({ length: 2 }, (_, i) => `x${i}`),
      [] as string[], // exactly-full first page forces a follow-up that returns empty
    ];
    const nextPage = jest.fn(async () => pages.shift() ?? []);

    const total = await scanAndEnqueue(queue as never, nextPage, msg, 2);

    expect(total).toBe(2);
    expect(nextPage).toHaveBeenCalledTimes(2);
  });

  it("enqueues nothing when there are no eligible users", async () => {
    const queue = mockQueue();
    const nextPage = jest.fn(async () => [] as string[]);
    const total = await scanAndEnqueue(queue as never, nextPage, msg, 1000);
    expect(total).toBe(0);
    expect(queue.sendBatch).not.toHaveBeenCalled();
  });
});

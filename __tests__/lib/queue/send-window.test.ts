/**
 * Local-time send window for fanout push producers
 * (src/workers/cron/fanout-producer.ts sendWindowDelaySeconds) + the
 * per-message delay pass-through in scanAndEnqueue/sendFanoutBatch.
 *
 * Fixed instant for all cases: 2026-07-05T09:00:00Z (the Sunday-digest
 * dispatch hour). July = DST in the US (CDT/PDT), no DST in NZ.
 */

import {
  sendWindowDelaySeconds,
  scanAndEnqueue,
  type FanoutTarget,
} from "@/src/workers/cron/fanout-producer";

const AT = new Date("2026-07-05T09:00:00Z");

describe("sendWindowDelaySeconds", () => {
  it("returns 0 for a missing timezone", () => {
    expect(sendWindowDelaySeconds(null, AT)).toBe(0);
    expect(sendWindowDelaySeconds(undefined, AT)).toBe(0);
    expect(sendWindowDelaySeconds("", AT)).toBe(0);
  });

  it("returns 0 for an unknown timezone string (fail toward sending now)", () => {
    expect(sendWindowDelaySeconds("Not/AZone", AT)).toBe(0);
  });

  it("returns 0 when local time is already inside 09:00–20:59", () => {
    // Berlin in July is UTC+2 → 11:00 local.
    expect(sendWindowDelaySeconds("Europe/Berlin", AT)).toBe(0);
  });

  it("delays a pre-dawn US delivery to 09:00 local", () => {
    // Chicago (CDT, UTC-5) → 04:00 local → 5h to 09:00.
    expect(sendWindowDelaySeconds("America/Chicago", AT)).toBe(5 * 3600);
    // Los Angeles (PDT, UTC-7) → 02:00 local → 7h.
    expect(sendWindowDelaySeconds("America/Los_Angeles", AT)).toBe(7 * 3600);
  });

  it("caps the delay at the CF Queues 12h maximum", () => {
    // Auckland in July (NZST, UTC+12) → 21:00 local — just past the window;
    // next 09:00 is exactly 12h away, the cap boundary.
    expect(sendWindowDelaySeconds("Pacific/Auckland", AT)).toBe(43_200);
  });
});

describe("scanAndEnqueue delay pass-through", () => {
  function captureQueue() {
    const batches: Array<Array<{ body: unknown; delaySeconds?: number }>> = [];
    return {
      batches,
      queue: {
        sendBatch: async (msgs: Array<{ body: unknown; delaySeconds?: number }>) => {
          batches.push(msgs);
        },
      } as never,
    };
  }

  it("carries per-target delaySeconds onto the queue message; bare ids send immediately", async () => {
    const { queue, batches } = captureQueue();
    const page: FanoutTarget[] = [{ id: "a", delaySeconds: 120 }, { id: "b" }, "c"];
    let served = false;

    const total = await scanAndEnqueue(
      queue,
      async () => {
        if (served) return [];
        served = true;
        return page;
      },
      (userId) => ({ kind: "weekly_digest", userId, runDate: "2026-07-05" }),
      10,
    );

    expect(total).toBe(3);
    const sent = batches.flat();
    expect(sent).toHaveLength(3);
    expect(sent[0]).toEqual({
      body: { kind: "weekly_digest", userId: "a", runDate: "2026-07-05" },
      delaySeconds: 120,
    });
    expect(sent[1]).toEqual({ body: { kind: "weekly_digest", userId: "b", runDate: "2026-07-05" } });
    expect(sent[2]).toEqual({ body: { kind: "weekly_digest", userId: "c", runDate: "2026-07-05" } });
  });
});

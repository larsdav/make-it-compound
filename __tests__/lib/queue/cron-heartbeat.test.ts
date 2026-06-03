/**
 * Tests for the cron heartbeat staleness alerting
 * (src/workers/cron/heartbeat.ts).
 *
 * The fan-out refactor removed the "cursor didn't wrap" coverage risk; the new
 * failure mode is a producer cron that silently stops firing. recordCronRun
 * stamps a KV heartbeat; checkCronHeartbeats alerts when one goes stale.
 */

import { mockKVNamespace } from "../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockSendAdminAlert = jest.fn<Promise<void>, any[]>(async () => undefined);
jest.mock("@/src/workers/cron/alert-email", () => ({
  sendAdminAlert: (...args: any[]) => mockSendAdminAlert(...args),
}));

import { recordCronRun, checkCronHeartbeats } from "@/src/workers/cron/heartbeat";

const DAY = 86_400_000;

function envWith(kv: ReturnType<typeof mockKVNamespace>): any {
  return { KV_CACHE: kv, RESEND_API_KEY: "k", ADMIN_ALERT_EMAIL: "a@b.com" };
}

beforeEach(() => jest.clearAllMocks());

describe("recordCronRun", () => {
  it("writes a heartbeat with timestamp + count, no TTL", async () => {
    const kv = mockKVNamespace();
    await recordCronRun(kv as never, "weekly_score", 4200);
    expect(kv.put).toHaveBeenCalledTimes(1);
    const [key, value, opts] = kv.put.mock.calls[0];
    expect(key).toBe("cron:heartbeat:weekly_score");
    expect(JSON.parse(value)).toMatchObject({ count: 4200 });
    expect(JSON.parse(value).at).toBeDefined();
    expect(opts).toBeUndefined(); // no expirationTtl — must outlive the staleness window
  });

  it("no-ops without a KV binding", async () => {
    await expect(recordCronRun(undefined, "nudge", 1)).resolves.toBeUndefined();
  });
});

describe("checkCronHeartbeats", () => {
  it("alerts when a tracked cron is past its staleness window", async () => {
    const kv = mockKVNamespace();
    const stale = new Date(Date.now() - 10 * DAY).toISOString();
    kv.get.mockImplementation(async (key: string) =>
      key === "cron:heartbeat:weekly_score" ? { at: stale, count: 10 } : null,
    );

    await checkCronHeartbeats(envWith(kv));

    expect(mockSendAdminAlert).toHaveBeenCalledTimes(1);
    const call = mockSendAdminAlert.mock.calls[0]!;
    expect(call[1]).toBe("cron-alert");          // subjectTag
    expect(call[2]).toContain("weekly_score");   // subject
    // Dedup marker written for today.
    expect(kv.put).toHaveBeenCalledWith(
      expect.stringMatching(/^cron:heartbeat:alerted:weekly_score:/),
      "1",
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("does NOT alert when the heartbeat is fresh", async () => {
    const kv = mockKVNamespace();
    const fresh = new Date(Date.now() - 2 * DAY).toISOString();
    kv.get.mockImplementation(async (key: string) =>
      key.startsWith("cron:heartbeat:") && !key.includes("alerted")
        ? { at: fresh, count: 10 }
        : null,
    );
    await checkCronHeartbeats(envWith(kv));
    expect(mockSendAdminAlert).not.toHaveBeenCalled();
  });

  it("does NOT alert when a cron has never recorded a run (no false positive on fresh deploy)", async () => {
    const kv = mockKVNamespace();
    kv.get.mockResolvedValue(null);
    await checkCronHeartbeats(envWith(kv));
    expect(mockSendAdminAlert).not.toHaveBeenCalled();
  });

  it("respects the per-day dedup marker", async () => {
    const kv = mockKVNamespace();
    const stale = new Date(Date.now() - 40 * DAY).toISOString();
    kv.get.mockImplementation(async (key: string) => {
      if (key === "cron:heartbeat:monthly_report") return { at: stale, count: 1 };
      if (key.startsWith("cron:heartbeat:alerted:monthly_report")) return "1"; // already alerted today
      return null;
    });
    await checkCronHeartbeats(envWith(kv));
    expect(mockSendAdminAlert).not.toHaveBeenCalled();
  });
});

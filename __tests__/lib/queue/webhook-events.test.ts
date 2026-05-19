/**
 * Tests for lib/queue/webhook-events.ts — idempotent recording against D1.
 *
 * D1 returns meta.changes=1 on a successful INSERT, 0 on a no-op (ON CONFLICT
 * DO NOTHING). The implementation uses this to decide isDuplicate.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { recordWebhookEvent, markEventProcessed } from "@/lib/queue/webhook-events";

beforeEach(() => {
  jest.clearAllMocks();
  // Default: insert succeeds (1 row changed)
  env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_AUDIT._stmt.first.mockResolvedValue(null);
});

describe("recordWebhookEvent", () => {
  it("returns isDuplicate=false when the insert succeeds (changes=1)", async () => {
    const result = await recordWebhookEvent({
      source: "plaid",
      payloadHash: "hash-abc",
      rawPayload: { webhook_type: "TRANSACTIONS" },
    });
    expect(result.isDuplicate).toBe(false);
    expect(typeof result.eventId).toBe("string");
    expect(result.eventId.length).toBeGreaterThan(0);
  });

  it("returns isDuplicate=true + existingStatus when ON CONFLICT was a no-op", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValueOnce({ id: "evt-existing", status: "processed" });

    const result = await recordWebhookEvent({
      source: "plaid",
      payloadHash: "hash-abc",
      rawPayload: {},
    });
    expect(result.isDuplicate).toBe(true);
    expect(result.eventId).toBe("evt-existing");
    expect(result.existingStatus).toBe("processed");
  });

  it("throws when insert errors with a non-conflict error", async () => {
    env.DB_AUDIT._stmt.run.mockRejectedValueOnce(new Error("connection refused"));
    await expect(
      recordWebhookEvent({ source: "plaid", payloadHash: "h", rawPayload: {} }),
    ).rejects.toThrow(/connection refused/);
  });

  it("throws when ON CONFLICT no-op'd but lookup returns null", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValueOnce(null);
    await expect(
      recordWebhookEvent({ source: "plaid", payloadHash: "h", rawPayload: {} }),
    ).rejects.toThrow(/duplicate insert but lookup failed/);
  });
});

describe("markEventProcessed", () => {
  it("issues an UPDATE on webhook_events with status='processed'", async () => {
    await expect(markEventProcessed("evt-1")).resolves.toBeUndefined();
    const prepares = env.DB_AUDIT.prepare.mock.calls.map((c) => c[0] as string);
    expect(prepares.some((s) => s.includes("UPDATE webhook_events") && s.includes("status = 'processed'"))).toBe(true);
  });
});

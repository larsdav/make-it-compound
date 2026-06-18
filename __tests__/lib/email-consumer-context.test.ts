/**
 * Regression: trackedSend must NOT throw when the Cloudflare context is
 * unavailable.
 *
 * Incident (2026-06-18, Sentry): lib/email.ts `trackEmailSend` called
 * `getCloudflareContext` unconditionally for best-effort counter bookkeeping.
 * That accessor resolves only inside the main (OpenNext) worker's request
 * context. When the SAME email helper runs from the CONSUMER worker — e.g. the
 * coach activation reminder via fanout — there is no OpenNext context and the
 * accessor throws. Because trackedSend already SENT the email before bumping
 * the counter, the throw bubbled to the queue handler, which retried the
 * message and RE-SENT the email (the per-coach dedup marker is written only
 * after a successful send). So the counter telemetry could re-send a real
 * email N times. trackEmailSend must swallow a missing context.
 */

// A Resend stub whose send always "succeeds" so trackedSend reaches the
// counter-bookkeeping step where the bug lived.
const send = jest.fn().mockResolvedValue({ error: null });
jest.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

// Simulate the consumer worker: getCloudflareContext throws (no OpenNext ctx).
jest.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: jest.fn(() => {
    throw new Error("getCloudflareContext called outside the Worker request context");
  }),
}));

import { trackedSend } from "@/lib/email";

describe("trackedSend — no Cloudflare context (consumer worker)", () => {
  const prevKey = process.env.RESEND_API_KEY;
  beforeAll(() => {
    // Set so createResendClient resolves from process.env and never touches
    // the (also context-dependent) getEnvAsync path.
    process.env.RESEND_API_KEY = "re_test_key";
  });
  afterAll(() => {
    process.env.RESEND_API_KEY = prevKey;
  });

  it("sends the email and resolves even though the counter context is missing", async () => {
    await expect(
      trackedSend({ to: "coach@test.com", subject: "Activate", html: "<p>hi</p>" }),
    ).resolves.toBeUndefined();
    // The email itself must have gone out exactly once — the bug re-sent it.
    expect(send).toHaveBeenCalledTimes(1);
  });
});

/**
 * Regression test for the coach-activation-reminder idempotency key.
 *
 * The body of this email embeds `daysApproved`, which rolls over at the coach's
 * `approved_at` time-of-day — NOT at UTC midnight. A per-CALENDAR-DAY key
 * therefore collided: two attempts within one UTC day (the producing cron runs
 * ~02:00 UTC, plus queue retries) could straddle the `daysApproved` increment,
 * yielding the SAME key with a DIFFERENT body and Resend's "idempotency key
 * used but request body modified" rejection. The key must track `daysApproved`,
 * the one value that varies the body.
 */

const sendMock = jest.fn(async (..._args: unknown[]) => ({ data: { id: "re_test" }, error: null }));

jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: sendMock },
  })),
}));

// Force the post-send counter bookkeeping to take its no-context branch (the
// consumer-worker reality this email runs in) so the test exercises only the
// send + idempotency-key path.
jest.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    throw new Error("no cf context in test");
  },
  initOpenNextCloudflareForDev: () => undefined,
}));

import { sendCoachActivationReminderEmail } from "@/lib/email";

const ORIGINAL_KEY = process.env.RESEND_API_KEY;

beforeEach(() => {
  sendMock.mockClear();
  process.env.RESEND_API_KEY = "re_fake_key";
});

afterAll(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIGINAL_KEY;
});

/** Pull the idempotency key out of the 2nd arg to resend.emails.send. */
function lastIdempotencyKey(): string | undefined {
  const call = sendMock.mock.calls.at(-1);
  return (call?.[1] as { idempotencyKey?: string } | undefined)?.idempotencyKey;
}

describe("sendCoachActivationReminderEmail idempotency key", () => {
  it("is scoped to email + daysApproved (not the wall-clock date)", async () => {
    await sendCoachActivationReminderEmail({
      email: "coach@example.com",
      coachName: "Pat Coach",
      daysApproved: 7,
    });
    expect(lastIdempotencyKey()).toBe("coach-activation-reminder/coach@example.com/7");
  });

  it("is identical across retries with the same daysApproved (truly idempotent)", async () => {
    const input = { email: "coach@example.com", coachName: "Pat Coach", daysApproved: 7 };
    await sendCoachActivationReminderEmail(input);
    const first = lastIdempotencyKey();
    await sendCoachActivationReminderEmail(input);
    const second = lastIdempotencyKey();
    expect(first).toBe(second);
  });

  it("changes when daysApproved increments — a genuinely new body gets a fresh key", async () => {
    await sendCoachActivationReminderEmail({
      email: "coach@example.com",
      coachName: "Pat Coach",
      daysApproved: 6,
    });
    const day6 = lastIdempotencyKey();
    await sendCoachActivationReminderEmail({
      email: "coach@example.com",
      coachName: "Pat Coach",
      daysApproved: 7,
    });
    const day7 = lastIdempotencyKey();
    expect(day6).not.toBe(day7);
    // And the body actually differs, confirming the key MUST differ.
    const body6 = (sendMock.mock.calls[0]?.[0] as { html: string }).html;
    const body7 = (sendMock.mock.calls[1]?.[0] as { html: string }).html;
    expect(body6).toContain("6 days ago");
    expect(body7).toContain("7 days ago");
  });
});

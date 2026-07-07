/**
 * lib/email/cloudflare-send.ts — the Cloudflare Email Sending wrapper used
 * by the 2026-07-07 provider split (digests + admin alerts via Cloudflare,
 * Resend fallback everywhere).
 */

import {
  sendViaCloudflare,
  cfEmailErrorCode,
  isCfRecipientSuppressed,
  CF_EMAIL_DEFAULT_FROM,
  type CloudflareEmailSender,
} from "@/lib/email/cloudflare-send";

function mockBinding(impl?: (msg: unknown) => Promise<{ messageId?: string }>) {
  const calls: unknown[] = [];
  const binding: CloudflareEmailSender = {
    send: async (msg) => {
      calls.push(msg);
      return impl ? impl(msg) : { messageId: "test-id" };
    },
  };
  return { binding, calls };
}

describe("sendViaCloudflare", () => {
  it("sends with the default Compound from-address when none given", async () => {
    const { binding, calls } = mockBinding();
    await sendViaCloudflare(binding, {
      to: "user@example.com",
      subject: "Hi",
      html: "<p>Hello</p>",
      text: "Hello",
    });
    expect(calls).toHaveLength(1);
    const sent = calls[0] as { from: { email: string }; text: string };
    expect(sent.from).toEqual(CF_EMAIL_DEFAULT_FROM);
    expect(sent.text).toBe("Hello");
  });

  it("derives a plain-text fallback when text is omitted", async () => {
    const { binding, calls } = mockBinding();
    await sendViaCloudflare(binding, {
      to: "admin@example.com",
      subject: "Alert",
      html: "<div><h2>Broken</h2><p>3 rows</p></div>",
    });
    const sent = calls[0] as { text: string };
    expect(sent.text).toBe("Broken 3 rows");
  });

  it("propagates binding errors (callers own the fallback policy)", async () => {
    const { binding } = mockBinding(async () => {
      throw Object.assign(new Error("quota"), { code: "E_DAILY_LIMIT_EXCEEDED" });
    });
    await expect(
      sendViaCloudflare(binding, { to: "a@b.com", subject: "x", html: "<p>x</p>" }),
    ).rejects.toThrow("quota");
  });
});

describe("error-code helpers", () => {
  it("extracts E_* codes from binding errors", () => {
    const err = Object.assign(new Error("nope"), { code: "E_RECIPIENT_SUPPRESSED" });
    expect(cfEmailErrorCode(err)).toBe("E_RECIPIENT_SUPPRESSED");
    expect(isCfRecipientSuppressed(err)).toBe(true);
  });

  it("returns null / false for plain errors", () => {
    expect(cfEmailErrorCode(new Error("boom"))).toBeNull();
    expect(isCfRecipientSuppressed(new Error("boom"))).toBe(false);
    expect(cfEmailErrorCode("string")).toBeNull();
    expect(isCfRecipientSuppressed(undefined)).toBe(false);
  });
});

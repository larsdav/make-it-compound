/**
 * lib/email/bounce-suppression.ts — the KV suppression list fed by the
 * Resend webhook (permanent bounces / complaints) and read by the consumer's
 * sendQueuedEmail before digest sends.
 */

import type { KVNamespace } from "@cloudflare/workers-types";
import {
  emailSuppressionKey,
  markEmailSuppressed,
  getEmailSuppression,
} from "@/lib/email/bounce-suppression";

function mockKv() {
  const store = new Map<string, { value: string; ttl?: number }>();
  const kv = {
    get: async (key: string) => store.get(key)?.value ?? null,
    put: async (key: string, value: string, opts?: { expirationTtl?: number }) => {
      store.set(key, { value, ttl: opts?.expirationTtl });
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

describe("emailSuppressionKey", () => {
  it("normalizes case and whitespace so webhook + consumer agree", () => {
    expect(emailSuppressionKey("  User@Example.COM ")).toBe("email_bounce:user@example.com");
  });
});

describe("markEmailSuppressed / getEmailSuppression", () => {
  it("round-trips a bounce with a 90-day TTL", async () => {
    const { kv, store } = mockKv();
    await markEmailSuppressed(kv, "user@example.com", "bounce", "2026-07-07T00:00:00Z");
    const entry = store.get("email_bounce:user@example.com");
    expect(entry?.ttl).toBe(90 * 24 * 60 * 60);
    const got = await getEmailSuppression(kv, "USER@example.com");
    expect(got).toEqual({ kind: "bounce", at: "2026-07-07T00:00:00Z" });
  });

  it("gives complaints the longer 365-day TTL", async () => {
    const { kv, store } = mockKv();
    await markEmailSuppressed(kv, "angry@example.com", "complaint");
    expect(store.get("email_bounce:angry@example.com")?.ttl).toBe(365 * 24 * 60 * 60);
  });

  it("ignores garbage input instead of writing junk keys", async () => {
    const { kv, store } = mockKv();
    await markEmailSuppressed(kv, "", "bounce");
    await markEmailSuppressed(kv, "not-an-email", "bounce");
    expect(store.size).toBe(0);
    expect(await getEmailSuppression(kv, "")).toBeNull();
  });

  it("fails open: KV errors suppress nothing and throw nothing", async () => {
    const broken = {
      get: async () => { throw new Error("kv down"); },
      put: async () => { throw new Error("kv down"); },
    } as unknown as KVNamespace;
    await expect(markEmailSuppressed(broken, "a@b.com", "bounce")).resolves.toBeUndefined();
    await expect(getEmailSuppression(broken, "a@b.com")).resolves.toBeNull();
  });

  it("fails open on unparseable stored values", async () => {
    const { kv, store } = mockKv();
    store.set("email_bounce:a@b.com", { value: "not json" });
    expect(await getEmailSuppression(kv, "a@b.com")).toBeNull();
  });
});

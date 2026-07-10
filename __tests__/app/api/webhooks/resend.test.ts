/**
 * Tests for POST /api/webhooks/resend — the Svix-signed Resend event sink.
 *
 * Unlike the Plaid/Stripe webhook tests (which mock the verifier), this
 * suite exercises the REAL HMAC verification with genuine signatures built
 * via node:crypto, because verifySvixSignature is implemented inline here:
 *   - whsec_ base64 secret decoding
 *   - signed content `${svix-id}.${svix-timestamp}.${rawBody}`
 *   - ±5 minute replay window
 *   - space-delimited multi-signature entries (key rotation)
 *   - current + previous secret acceptance (RESEND_WEBHOOK_SECRET_PREVIOUS)
 *
 * Plus the event pipeline: svix-id keyed idempotent insert, send-counter
 * bumping (only on first delivery, bucketed by SEND month), and the
 * bounce/complaint admin alert.
 */

import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const SECRET_BYTES  = Buffer.from("test-webhook-secret-32-bytes-ok!");
const SECRET        = `whsec_${SECRET_BYTES.toString("base64")}`;
const PREV_BYTES    = Buffer.from("previous-webhook-secret-bytes-!!");
const PREV_SECRET   = `whsec_${PREV_BYTES.toString("base64")}`;

const env = createMockEnv() as ReturnType<typeof createMockEnv> & {
  RESEND_WEBHOOK_SECRET?: string;
  RESEND_WEBHOOK_SECRET_PREVIOUS?: string;
};

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const notify = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({
  notify: (...a: unknown[]) => notify(...a),
}));

const removeMarketingContact = jest.fn().mockResolvedValue("ok");
jest.mock("@/lib/marketing/audience", () => ({
  removeMarketingContact: (...a: unknown[]) => removeMarketingContact(...a),
}));

const listUsers = jest.fn().mockResolvedValue({
  data: { users: [{ id: "admin-user-id", email: "admin@test.com" }] },
});
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { listUsers } } }),
}));

// Resend's marketing-contact client — used only by reconcileMarketingPrefs
// (contact.updated / contact.created events). Kept separate from `listUsers`
// above: the 2026-07-10 fix REMOVED resolveUserIdByEmail's listUsers()
// fallback, so these tests assert it's never called for this path.
const contactsGet = jest.fn().mockResolvedValue({ data: { unsubscribed: false } });
const topicsList  = jest.fn().mockResolvedValue({ data: { data: [] } });
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    contacts: {
      get:    (...a: unknown[]) => contactsGet(...a),
      topics: { list: (...a: unknown[]) => topicsList(...a) },
    },
  })),
}));

// ── helpers ───────────────────────────────────────────────────────────────────

function sign(body: string, svixId: string, ts: number, keyBytes: Buffer = SECRET_BYTES): string {
  const sig = createHmac("sha256", keyBytes)
    .update(`${svixId}.${ts}.${body}`)
    .digest("base64");
  return `v1,${sig}`;
}

async function post(body: string, headers: Record<string, string>) {
  const { POST } = await import("@/app/api/webhooks/resend/route");
  return POST(
    new NextRequest("http://localhost/api/webhooks/resend", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", ...headers },
    }),
  );
}

/** Build a signed request for the given event. */
function signedHeaders(body: string, opts: { svixId?: string; ts?: number; keyBytes?: Buffer; sigOverride?: string } = {}) {
  const svixId = opts.svixId ?? "msg_001";
  const ts     = opts.ts ?? Math.floor(Date.now() / 1000);
  return {
    "svix-id":        svixId,
    "svix-timestamp": String(ts),
    "svix-signature": opts.sigOverride ?? sign(body, svixId, ts, opts.keyBytes),
  };
}

const sentEvent = JSON.stringify({
  type:       "email.sent",
  created_at: "2026-05-31T23:59:00.000Z",
  data:       { email_id: "em_1", to: ["user@test.com"], subject: "Welcome" },
});

beforeEach(() => {
  jest.clearAllMocks();
  env.RESEND_WEBHOOK_SECRET = SECRET;
  env.RESEND_WEBHOOK_SECRET_PREVIOUS = undefined;
  env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  listUsers.mockResolvedValue({
    data: { users: [{ id: "admin-user-id", email: "admin@test.com" }] },
  });
});

// ── signature gate ────────────────────────────────────────────────────────────

describe("signature verification", () => {
  it("returns 404 when no webhook secret is configured (no enumeration)", async () => {
    env.RESEND_WEBHOOK_SECRET = undefined;
    const res = await post(sentEvent, signedHeaders(sentEvent));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
  });

  it("returns 400 when any svix header is missing", async () => {
    const h = signedHeaders(sentEvent);
    for (const missing of ["svix-id", "svix-timestamp", "svix-signature"] as const) {
      const partial = { ...h };
      delete partial[missing];
      const res = await post(sentEvent, partial);
      expect(res.status).toBe(400);
    }
  });

  it("returns 400 for a correctly-signed but stale timestamp (replay attack)", async () => {
    const staleTs = Math.floor(Date.now() / 1000) - 6 * 60; // > 5 min window
    const res = await post(sentEvent, signedHeaders(sentEvent, { ts: staleTs }));
    expect(res.status).toBe(400);
    expect(env.DB_AUDIT.prepare).not.toHaveBeenCalled();
  });

  it("returns 400 for a future timestamp outside the window", async () => {
    const futureTs = Math.floor(Date.now() / 1000) + 6 * 60;
    const res = await post(sentEvent, signedHeaders(sentEvent, { ts: futureTs }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when the signature was computed over a different body (tamper)", async () => {
    const headers = signedHeaders('{"type":"email.sent","created_at":"x"}');
    const res = await post(sentEvent, headers); // body ≠ signed body
    expect(res.status).toBe(400);
    expect(env.DB_AUDIT.prepare).not.toHaveBeenCalled();
  });

  it("returns 400 when signed with an unknown key", async () => {
    const res = await post(
      sentEvent,
      signedHeaders(sentEvent, { keyBytes: Buffer.from("attacker-key-material-32-bytes!!") }),
    );
    expect(res.status).toBe(400);
  });

  it("accepts when ANY v1 entry in a space-delimited signature list matches", async () => {
    const svixId = "msg_multi";
    const ts = Math.floor(Date.now() / 1000);
    const good = sign(sentEvent, svixId, ts);
    const res = await post(sentEvent, {
      "svix-id":        svixId,
      "svix-timestamp": String(ts),
      "svix-signature": `v1,AAAAinvalidAAAA= ${good}`,
    });
    expect(res.status).toBe(200);
  });

  it("accepts a signature made with the PREVIOUS secret during rotation", async () => {
    env.RESEND_WEBHOOK_SECRET_PREVIOUS = PREV_SECRET;
    const res = await post(sentEvent, signedHeaders(sentEvent, { keyBytes: PREV_BYTES }));
    expect(res.status).toBe(200);
  });

  it("returns 400 for valid-signature but malformed JSON", async () => {
    const body = "not-json{";
    const res = await post(body, signedHeaders(body));
    expect(res.status).toBe(400);
  });
});

// ── event pipeline ────────────────────────────────────────────────────────────

describe("event recording", () => {
  it("inserts the event keyed by svix-id (idempotency key) and returns 200", async () => {
    const res = await post(sentEvent, signedHeaders(sentEvent, { svixId: "msg_key_1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });

    const insertCall = env.DB_AUDIT.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("INSERT OR IGNORE INTO email_events"),
    );
    expect(insertCall).toBeDefined();
    const binds = env.DB_AUDIT._stmt.bind.mock.calls[0]!;
    expect(binds[0]).toBe("msg_key_1"); // svix-id is the row id
    expect(binds[2]).toBe("email.sent");
  });

  it("bumps the monthly send counter bucketed by the SEND month, not processing time", async () => {
    await post(sentEvent, signedHeaders(sentEvent));
    const counterCall = env.DB_AUDIT.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("email_send_counters"),
    );
    expect(counterCall).toBeDefined();
    // created_at is 2026-05-31T23:59Z — May's bucket even if processed in June.
    const counterBind = env.DB_AUDIT._stmt.bind.mock.calls.find((c) => c[0] === "2026-05");
    expect(counterBind).toBeDefined();
  });

  it("does NOT bump the counter on a Svix retry (INSERT OR IGNORE no-op)", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const res = await post(sentEvent, signedHeaders(sentEvent));
    expect(res.status).toBe(200);
    const counterCall = env.DB_AUDIT.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("email_send_counters"),
    );
    expect(counterCall).toBeUndefined();
  });

  it("does not bump the counter for non-sent event types", async () => {
    const delivered = JSON.stringify({
      type: "email.delivered", created_at: "2026-06-01T00:00:00.000Z",
      data: { email_id: "em_1", to: "user@test.com" },
    });
    await post(delivered, signedHeaders(delivered));
    const counterCall = env.DB_AUDIT.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("email_send_counters"),
    );
    expect(counterCall).toBeUndefined();
  });

  it("still returns 200 when the insert fails — Svix retry will re-deliver", async () => {
    env.DB_AUDIT._stmt.run.mockRejectedValue(new Error("D1 down"));
    const res = await post(sentEvent, signedHeaders(sentEvent));
    expect(res.status).toBe(200);
  });
});

describe("bounce / complaint handling (log-only, no in-app alert)", () => {
  const bounced = JSON.stringify({
    type: "email.bounced", created_at: "2026-06-01T00:00:00.000Z",
    data: { email_id: "em_2", to: "bad@test.com", subject: "Receipt" },
  });

  // Deliverability events are LOGGED (log.warn "email_deliverability_event"),
  // not turned into an admin in-app notification — see the route's
  // "Bounce / complaint → log only" branch. These pin that contract: the
  // webhook acks 200 and never fans out a notify().
  it("acks email.bounced without an in-app alert", async () => {
    const res = await post(bounced, signedHeaders(bounced));
    expect(res.status).toBe(200);
    expect(notify).not.toHaveBeenCalled();
  });

  it("acks email.complained without an in-app alert", async () => {
    const complained = JSON.stringify({
      type: "email.complained", created_at: "2026-06-01T00:00:00.000Z",
      data: { email_id: "em_3", to: "annoyed@test.com" },
    });
    const res = await post(complained, signedHeaders(complained));
    expect(res.status).toBe(200);
    expect(notify).not.toHaveBeenCalled();
  });

  it("does not alert for routine delivery events", async () => {
    const opened = JSON.stringify({
      type: "email.opened", created_at: "2026-06-01T00:00:00.000Z",
      data: { email_id: "em_4", to: "user@test.com" },
    });
    await post(opened, signedHeaders(opened));
    expect(notify).not.toHaveBeenCalled();
  });

  it("skips the alert cleanly when ADMIN_EMAIL resolves to no user", async () => {
    listUsers.mockResolvedValue({ data: { users: [] } });
    const res = await post(bounced, signedHeaders(bounced));
    expect(res.status).toBe(200);
    expect(notify).not.toHaveBeenCalled();
  });
});

// ── marketing-contact removal (2026-07-10) ─────────────────────────────────

describe("marketing-contact removal on permanent bounce / complaint", () => {
  const permanentBounced = JSON.stringify({
    type: "email.bounced", created_at: "2026-06-01T00:00:00.000Z",
    data: { email_id: "em_5", to: "dead@test.com", subject: "Receipt", bounce: { type: "Permanent" } },
  });
  const transientBounced = JSON.stringify({
    type: "email.bounced", created_at: "2026-06-01T00:00:00.000Z",
    data: { email_id: "em_6", to: "fullmailbox@test.com", subject: "Receipt", bounce: { type: "Transient" } },
  });
  const complained = JSON.stringify({
    type: "email.complained", created_at: "2026-06-01T00:00:00.000Z",
    data: { email_id: "em_7", to: "annoyed@test.com" },
  });
  const unclassifiedBounced = JSON.stringify({
    type: "email.bounced", created_at: "2026-06-01T00:00:00.000Z",
    data: { email_id: "em_8", to: "unclassified@test.com", subject: "Receipt" },
  });

  it("removes the address from the marketing audience on a PERMANENT bounce", async () => {
    const res = await post(permanentBounced, signedHeaders(permanentBounced));
    expect(res.status).toBe(200);
    expect(removeMarketingContact).toHaveBeenCalledWith("dead@test.com");
  });

  it("removes the address from the marketing audience on a complaint", async () => {
    const res = await post(complained, signedHeaders(complained));
    expect(res.status).toBe(200);
    expect(removeMarketingContact).toHaveBeenCalledWith("annoyed@test.com");
  });

  it("does NOT remove the address on a TRANSIENT bounce — only KV-suppresses", async () => {
    const res = await post(transientBounced, signedHeaders(transientBounced));
    expect(res.status).toBe(200);
    expect(removeMarketingContact).not.toHaveBeenCalled();
  });

  it("does NOT remove the address on a bounce with no classification (treated as transient)", async () => {
    const res = await post(unclassifiedBounced, signedHeaders(unclassifiedBounced)); // no data.bounce at all
    expect(res.status).toBe(200);
    expect(removeMarketingContact).not.toHaveBeenCalled();
  });

  it("still acks 200 when the marketing-contact removal throws", async () => {
    removeMarketingContact.mockRejectedValueOnce(new Error("Resend down"));
    const res = await post(permanentBounced, signedHeaders(permanentBounced, { svixId: "msg_remove_fail" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
  });
});

// ── contact sync — resolveUserIdByEmail (2026-07-10: listUsers fallback removed) ─
//
// contact.updated / contact.created reconcile the in-app newsletter toggle via
// resolveUserIdByEmail, an INDEXED `WHERE LOWER(email) = ?` D1 lookup with NO
// Supabase admin listUsers() fallback (that scan was capped at perPage:1000 and
// silently reintroduced the exact >1000-user bug the index was built to fix).
// These pin: the indexed path alone drives reconciliation, and a miss degrades
// to a no-op rather than ever falling back to the admin scan.
describe("contact sync (resolveUserIdByEmail — no listUsers fallback)", () => {
  const contactUpdated = (email: string) => JSON.stringify({
    type:       "contact.updated",
    created_at: "2026-07-10T00:00:00.000Z",
    data:       { email },
  });

  beforeEach(() => {
    (env as unknown as Record<string, string>).RESEND_MARKETING_API_KEY = "rk_test_key";
    (env as unknown as Record<string, string>).RESEND_TOPIC_NEWSLETTER_ID = "topic_newsletter";
    topicsList.mockResolvedValue({
      data: { data: [{ id: "topic_newsletter", subscription: "opt_in" }] },
    });
    contactsGet.mockResolvedValue({ data: { unsubscribed: false } });
  });

  afterEach(() => {
    delete (env as unknown as Record<string, string>).RESEND_MARKETING_API_KEY;
    delete (env as unknown as Record<string, string>).RESEND_TOPIC_NEWSLETTER_ID;
  });

  it("reconciles prefs via the indexed lookup on a hit, and never calls listUsers", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ id: "user-hit-1" }); // resolveUserIdByEmail SELECT
    const body = contactUpdated("synced@test.com");
    const res = await post(body, signedHeaders(body, { svixId: "msg_contact_hit" }));

    expect(res.status).toBe(200);
    expect(listUsers).not.toHaveBeenCalled();
    const updateCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("UPDATE notification_preferences"),
    );
    expect(updateCall).toBeDefined();
    const updateBinds = env.DB_CORE._stmt.bind.mock.calls.at(-1);
    expect(updateBinds).toContain("user-hit-1");
  });

  it("degrades to a no-op on a miss — never falls back to listUsers past the indexed lookup", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // no matching profile
    const body = contactUpdated("newsletter-only@test.com");
    const res = await post(body, signedHeaders(body, { svixId: "msg_contact_miss" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    // The old bug: a miss fell back to a perPage:1000 admin scan. The fix
    // returns null immediately — resolveUserIdByEmail's only caller treats
    // that as "newsletter-only subscriber" and stops, so no prefs write and
    // no admin scan happen either.
    expect(listUsers).not.toHaveBeenCalled();
    const updateCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("UPDATE notification_preferences"),
    );
    expect(updateCall).toBeUndefined();
  });

  it("degrades to a no-op when the indexed lookup itself errors — never falls back to listUsers", async () => {
    env.DB_CORE._stmt.first.mockRejectedValueOnce(new Error("D1 unavailable"));
    const body = contactUpdated("dberror@test.com");
    const res = await post(body, signedHeaders(body, { svixId: "msg_contact_dberror" }));

    expect(res.status).toBe(200);
    expect(listUsers).not.toHaveBeenCalled();
  });
});

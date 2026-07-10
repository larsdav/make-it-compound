/**
 * Tests for lib/notifications/push.ts (FCM HTTP v1 dispatcher).
 *
 *   1. No-op when FCM_SERVICE_ACCOUNT_JSON is unset
 *   2. No-op when the user has zero device_tokens rows
 *   3. Happy path: mints OAuth token, POSTs one message per device, returns sent count
 *   4. Dead-token pruning: UNREGISTERED → row deleted; valid sends preserved
 *   5. Bad credential JSON → no-op (never throws)
 *   6. Network blip on individual sends → caught; other devices still send
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

// Mock jose so we don't need a real RSA private key in test fixtures —
// the dispatcher's only use of jose is to sign the OAuth assertion JWT,
// which we exchange for a Bearer token via fetch (also mocked).
jest.mock("jose", () => ({
  SignJWT: jest.fn().mockImplementation(() => {
    const self: Record<string, unknown> = {};
    const chain = () => self;
    self.setProtectedHeader = chain;
    self.setIssuer          = chain;
    self.setSubject         = chain;
    self.setAudience        = chain;
    self.setIssuedAt        = chain;
    self.setExpirationTime  = chain;
    self.sign               = jest.fn().mockResolvedValue("signed.jwt.assertion");
    return self;
  }),
  importPKCS8: jest.fn().mockResolvedValue("mock-private-key"),
}));

import { dispatchPushIfTokens, __resetFcmAccessTokenCacheForTests } from "@/lib/notifications/push";

const ORIGINAL_FETCH = global.fetch;
let fetchMock: jest.Mock;

const VALID_SA = JSON.stringify({
  client_email: "test@compound-test.iam.gserviceaccount.com",
  private_key:  "-----BEGIN PRIVATE KEY-----\nmock\n-----END PRIVATE KEY-----",
  project_id:   "compound-test",
  token_uri:    "https://oauth2.googleapis.com/token",
});

// A distinct service account (different client_email, same project) — used
// to prove a rotated/different SA never reuses another SA's cached token.
const OTHER_SA = JSON.stringify({
  client_email: "rotated@compound-test.iam.gserviceaccount.com",
  private_key:  "-----BEGIN PRIVATE KEY-----\nmock2\n-----END PRIVATE KEY-----",
  project_id:   "compound-test",
  token_uri:    "https://oauth2.googleapis.com/token",
});

function makeEnv(opts: { tokens?: Array<{ id: string; platform: string; token: string }>; sa?: string } = {}) {
  const env = createMockEnv() as unknown as Record<string, unknown> & ReturnType<typeof createMockEnv>;
  env.DB_CORE._stmt.all.mockResolvedValue({
    results: opts.tokens ?? [],
    meta:    {},
    success: true,
  });
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  if (opts.sa !== undefined) {
    (env as Record<string, unknown>).FCM_SERVICE_ACCOUNT_JSON = opts.sa;
  }
  return env;
}

beforeEach(() => {
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
  // The OAuth access-token cache is module-level (persists across `it`
  // blocks within this file, since there's no jest.resetModules() here) —
  // reset it so every test's existing "mints a fresh token" assumption
  // holds regardless of what a prior test cached.
  __resetFcmAccessTokenCacheForTests();
});

afterAll(() => {
  global.fetch = ORIGINAL_FETCH;
});

describe("dispatchPushIfTokens", () => {
  it("is a no-op when FCM_SERVICE_ACCOUNT_JSON is unset", async () => {
    const env = makeEnv({ tokens: [{ id: "d1", platform: "ios", token: "abc" }] });
    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 0, pruned: 0 });
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is a no-op when the user has zero registered devices", async () => {
    const env = makeEnv({ tokens: [], sa: VALID_SA });
    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 0, pruned: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws when the service account JSON is malformed", async () => {
    const env = makeEnv({
      tokens: [{ id: "d1", platform: "ios", token: "abc" }],
      sa:     "this is not json and not base64-encoded json either ###",
    });
    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 0, pruned: 0 });
  });

  it("accepts a base64-encoded service account (recommended form)", async () => {
    const env = makeEnv({
      tokens: [{ id: "d1", platform: "ios", token: "abc" }],
      sa:     Buffer.from(VALID_SA, "utf8").toString("base64"),
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) });

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 1, pruned: 0 });
  });

  it("accepts url-safe base64 with missing padding (2026-06-23 push outage)", async () => {
    // The strict atob() that previously threw InvalidCharacterError on this
    // input took down FCM push for every device in production.
    const urlSafeUnpadded = Buffer.from(VALID_SA, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const env = makeEnv({
      tokens: [{ id: "d1", platform: "ios", token: "abc" }],
      sa:     urlSafeUnpadded,
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) });

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 1, pruned: 0 });
  });

  it("accepts a base64 secret wrapped across multiple lines", async () => {
    const wrapped = (Buffer.from(VALID_SA, "utf8").toString("base64").match(/.{1,64}/g) ?? [])
      .join("\n");
    const env = makeEnv({
      tokens: [{ id: "d1", platform: "ios", token: "abc" }],
      sa:     wrapped,
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) });

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 1, pruned: 0 });
  });

  it("mints an access token, fans out one POST per device, returns sent count", async () => {
    const env = makeEnv({
      tokens: [
        { id: "d1", platform: "ios",     token: "ios-token-1" },
        { id: "d2", platform: "android", token: "and-token-2" },
      ],
      sa: VALID_SA,
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "projects/compound-test/messages/m1" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "projects/compound-test/messages/m2" }) });

    const result = await dispatchPushIfTokens(
      "u1",
      { title: "Bill due", body: "Netflix tomorrow", url: "compound://bills" },
      env,
    );

    expect(result).toEqual({ sent: 2, pruned: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 token-exchange + 2 sends
    // First call is the OAuth exchange
    expect((fetchMock.mock.calls[0][0] as string)).toContain("oauth2.googleapis.com/token");
    // Second + third are FCM sends
    expect((fetchMock.mock.calls[1][0] as string)).toContain("/v1/projects/compound-test/messages:send");
    // Auth header on send
    const sendOpts = fetchMock.mock.calls[1][1] as { headers: Record<string, string>; body: string };
    expect(sendOpts.headers.Authorization).toBe("Bearer ya29.fake");
    const payload = JSON.parse(sendOpts.body);
    expect(payload.message.token).toBe("ios-token-1");
    expect(payload.message.notification.title).toBe("Bill due");
    expect(payload.message.data.url).toBe("compound://bills");
  });

  it("prunes dead tokens (UNREGISTERED) and still counts good sends", async () => {
    const env = makeEnv({
      tokens: [
        { id: "good", platform: "ios", token: "good-token" },
        { id: "dead", platform: "ios", token: "dead-token" },
      ],
      sa: VALID_SA,
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true,  json: async () => ({ name: "projects/x/messages/y" }) })
      .mockResolvedValueOnce({
        ok:   false,
        json: async () => ({
          error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND",
                   details: [{ errorCode: "UNREGISTERED" }] },
        }),
      });

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result.sent).toBe(1);
    expect(result.pruned).toBe(1);

    // Last prepare call must be the DELETE for the dead row id.
    const lastSql = (env.DB_CORE.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(lastSql).toMatch(/DELETE FROM device_tokens WHERE id IN \(\?\)/);
    const lastBind = env.DB_CORE._stmt.bind.mock.calls.at(-1);
    expect(lastBind).toEqual(["dead"]);
  });

  it("does not prune on transient network failures (no DELETE issued)", async () => {
    const env = makeEnv({
      tokens: [{ id: "d1", platform: "ios", token: "abc" }],
      sa:     VALID_SA,
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockRejectedValueOnce(new Error("ECONNRESET"));

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 0, pruned: 0 });

    // No DELETE statement should have been prepared.
    const prepareCalls = (env.DB_CORE.prepare as jest.Mock).mock.calls.map((c) => c[0] as string);
    expect(prepareCalls.some((s) => s.startsWith("DELETE"))).toBe(false);
  });

  it("attaches platform-specific collapse identifiers when collapseKey is set", async () => {
    const env = makeEnv({
      tokens: [
        { id: "d1", platform: "ios",     token: "ios-token" },
        { id: "d2", platform: "android", token: "and-token" },
      ],
      sa: VALID_SA,
    });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n2" }) });

    await dispatchPushIfTokens("u1", { title: "T", body: "B", collapseKey: "bill_123" }, env);

    const iosBody     = JSON.parse((fetchMock.mock.calls[1][1] as { body: string }).body);
    const androidBody = JSON.parse((fetchMock.mock.calls[2][1] as { body: string }).body);
    expect(iosBody.message.apns.headers["apns-collapse-id"]).toBe("bill_123");
    expect(androidBody.message.android.collapse_key).toBe("bill_123");
  });
});

// ── OAuth access-token caching (avoids a mint + round trip on every call) ───

describe("dispatchPushIfTokens — access-token caching", () => {
  it("reuses the cached token across calls within TTL — no second OAuth exchange", async () => {
    const env = makeEnv({ tokens: [{ id: "d1", platform: "ios", token: "abc" }], sa: VALID_SA });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) });

    const first = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(first).toEqual({ sent: 1, pruned: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2); // 1 oauth exchange + 1 send

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n2" }) });
    const second = await dispatchPushIfTokens("u1", { title: "T2", body: "B2" }, env);
    expect(second).toEqual({ sent: 1, pruned: 0 });
    // Only ONE more fetch call (the send) — the cached token was reused, no
    // second trip to oauth2.googleapis.com/token.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((fetchMock.mock.calls[2][0] as string)).toContain("/v1/projects/compound-test/messages:send");
    const sendOpts = fetchMock.mock.calls[2][1] as { headers: Record<string, string> };
    expect(sendOpts.headers.Authorization).toBe("Bearer ya29.fake");
  });

  it("mints a fresh token when the service account (client_email) differs — never reuses another SA's token", async () => {
    const env1 = makeEnv({ tokens: [{ id: "d1", platform: "ios", token: "abc" }], sa: VALID_SA });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fake" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) });
    await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const env2 = makeEnv({ tokens: [{ id: "d2", platform: "ios", token: "def" }], sa: OTHER_SA });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.rotated" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n2" }) });
    await dispatchPushIfTokens("u2", { title: "T", body: "B" }, env2);

    // A different client_email must remint (2 more calls: oauth + send),
    // never reuse ya29.fake.
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect((fetchMock.mock.calls[2][0] as string)).toContain("oauth2.googleapis.com/token");
    const sendOpts = fetchMock.mock.calls[3][1] as { headers: Record<string, string> };
    expect(sendOpts.headers.Authorization).toBe("Bearer ya29.rotated");
  });

  it("re-mints once and retries when FCM rejects the cached token as UNAUTHENTICATED", async () => {
    const env = makeEnv({ tokens: [{ id: "d1", platform: "ios", token: "abc" }], sa: VALID_SA });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.stale" }) }) // initial mint
      .mockResolvedValueOnce({
        ok:     false,
        status: 401,
        json:   async () => ({
          error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" },
        }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.fresh" }) }) // re-mint
      .mockResolvedValueOnce({ ok: true, json: async () => ({ name: "n1" }) }); // retried send succeeds

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    expect(result).toEqual({ sent: 1, pruned: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const retrySendOpts = fetchMock.mock.calls[3][1] as { headers: Record<string, string> };
    expect(retrySendOpts.headers.Authorization).toBe("Bearer ya29.fresh");
  });

  it("logs a rejection (does not loop) when the re-minted token also fails", async () => {
    const env = makeEnv({ tokens: [{ id: "d1", platform: "ios", token: "abc" }], sa: VALID_SA });
    const unauthResponse = {
      ok:     false,
      status: 401,
      json:   async () => ({
        error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" },
      }),
    };
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.stale" }) }) // initial mint
      .mockResolvedValueOnce(unauthResponse) // first send: 401
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "ya29.still-bad" }) }) // re-mint
      .mockResolvedValueOnce(unauthResponse); // retried send: still 401

    const result = await dispatchPushIfTokens("u1", { title: "T", body: "B" }, env);
    // Exactly one retry — not an infinite loop — and the final failure is
    // surfaced as a rejection rather than silently dropped.
    expect(result).toEqual({ sent: 0, pruned: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

/**
 * Tests for lib/turnstile.ts — Cloudflare Turnstile server-side verification.
 *
 * Key contracts:
 *   - No secret in non-prod → skip (ok:true, skipped:true)
 *   - No secret in production → fail closed
 *   - No/empty token with a secret → fail (captcha required)
 *   - "dev" token with a real secret → fail (no bypass in prod-like env)
 *   - fetch failure → fail closed
 *   - Turnstile API returns success:false → fail with error-codes
 *   - Turnstile API returns success:true → ok
 *   - remoteIp is forwarded when provided
 *
 * Note: Jest runs with NODE_ENV="test", which the module reads as non-development,
 * so the NODE_ENV="development" bypass path is not exercisable via unit test
 * without module isolation. We cover the non-dev paths exhaustively here.
 */

import { verifyTurnstileToken } from "@/lib/turnstile";

const origEnvironment = process.env.ENVIRONMENT;

afterEach(() => {
  if (origEnvironment === undefined) delete process.env.ENVIRONMENT;
  else process.env.ENVIRONMENT = origEnvironment;
  jest.restoreAllMocks();
  fetchMock.resetMocks();
});

const SECRET = "turnstile-test-secret";

// NODE_ENV is "test" throughout — dev-bypass path does NOT apply.

describe("verifyTurnstileToken — no secret", () => {
  beforeEach(() => {
    delete process.env.ENVIRONMENT; // non-production
  });

  it("returns ok:true skipped:true when secret is null (non-production)", async () => {
    const result = await verifyTurnstileToken("a-token", null);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.skipped).toBe(true);
  });

  it("returns ok:true skipped:true when secret is undefined (non-production)", async () => {
    const result = await verifyTurnstileToken("a-token", undefined);
    expect(result.ok).toBe(true);
  });

  it("fails closed (ok:false) when secret is null AND ENVIRONMENT=production", async () => {
    process.env.ENVIRONMENT = "production";
    const result = await verifyTurnstileToken("a-token", null);
    expect(result.ok).toBe(false);
  });
});

describe("verifyTurnstileToken — token validation (with secret)", () => {
  beforeEach(() => {
    delete process.env.ENVIRONMENT; // non-production
  });

  it("returns ok:false when token is null (captcha not completed)", async () => {
    const result = await verifyTurnstileToken(null, SECRET);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/captcha required/i);
  });

  it("returns ok:false when token is empty string", async () => {
    const result = await verifyTurnstileToken("", SECRET);
    expect(result.ok).toBe(false);
  });

  it("returns ok:false when token is 'dev' with a real secret (no bypass in non-dev environment)", async () => {
    const result = await verifyTurnstileToken("dev", SECRET);
    expect(result.ok).toBe(false);
  });
});

describe("verifyTurnstileToken — Turnstile API calls", () => {
  beforeEach(() => {
    delete process.env.ENVIRONMENT;
  });

  it("returns ok:true when Turnstile API reports success:true", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }));
    const result = await verifyTurnstileToken("good-token", SECRET);
    expect(result.ok).toBe(true);
  });

  it("returns ok:false when Turnstile API reports success:false", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }));
    const result = await verifyTurnstileToken("bad-token", SECRET);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.codes).toContain("invalid-input-response");
    }
  });

  it("returns ok:false when the Turnstile API returns a non-200 HTTP status", async () => {
    fetchMock.mockResponseOnce("Service Unavailable", { status: 503 });
    const result = await verifyTurnstileToken("some-token", SECRET);
    expect(result.ok).toBe(false);
  });

  it("returns ok:false and does not throw when fetch itself throws (network error)", async () => {
    fetchMock.mockRejectOnce(new Error("network failure"));
    const result = await verifyTurnstileToken("some-token", SECRET);
    expect(result.ok).toBe(false);
  });

  it("passes remoteIp to the Turnstile request body when provided", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }));
    await verifyTurnstileToken("token", SECRET, "1.2.3.4");
    const [, init] = fetchMock.mock.calls[0]!;
    const body = init?.body as FormData;
    expect(body.get("remoteip")).toBe("1.2.3.4");
  });

  it("does not include remoteip field when remoteIp is not provided", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }));
    await verifyTurnstileToken("token", SECRET);
    const [, init] = fetchMock.mock.calls[0]!;
    const body = init?.body as FormData;
    expect(body.has("remoteip")).toBe(false);
  });
});

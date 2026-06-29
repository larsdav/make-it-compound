/**
 * /api/health tests against the D1 + KV health probe.
 *
 *   1. No / wrong token              → 404, empty body
 *   2. Correct token + KV+D1 healthy → 200 { status: "ok",       timestamp }
 *   3. Correct token + KV missing    → 503 { status: "degraded", timestamp }
 *   4. Correct token + D1 throws     → 503
 *   5. Rate-limited 10/min/IP        → 429 on the 11th
 *
 * Side-channel checks: no env-var name, secret, or error string ever in the body.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const SECRET = "x".repeat(40);

function makeReq(opts: { token?: string; ip?: string } = {}): NextRequest {
  const headers = new Headers();
  if (opts.token) headers.set("x-health-token", opts.token);
  headers.set("cf-connecting-ip", opts.ip ?? `127.0.0.${Math.floor(Math.random() * 250) + 1}`);
  return new NextRequest("http://localhost/api/health", { headers });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.HEALTH_CHECK_SECRET = SECRET;
  // Reset KV + D1 to a healthy baseline. The probe pings EVERY D1 database
  // (core, ledger, sessions, notifs, audit, cache), so seed them all — a
  // single-DB seed left the others returning the default null → false 503.
  env.KV_CACHE.get.mockResolvedValue(JSON.stringify({ ts: Date.now() }));
  env.KV_CACHE.put.mockResolvedValue(undefined);
  for (const db of [env.DB_CORE, env.DB_LEDGER, env.DB_SESSIONS, env.DB_NOTIFS, env.DB_AUDIT, env.DB_CACHE]) {
    db._stmt.first.mockResolvedValue({ ok: 1 });
  }
});

describe("GET /api/health — unauthorised callers see 404", () => {
  it("returns 404 with empty body when no token is sent", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq());
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
  });

  it("returns 404 when token is wrong", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq({ token: "y".repeat(40) }));
    expect(res.status).toBe(404);
  });

  it("returns 404 when HEALTH_CHECK_SECRET is unset (fails closed)", async () => {
    delete process.env.HEALTH_CHECK_SECRET;
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq({ token: SECRET }));
    expect(res.status).toBe(404);
  });

  it("never echoes the secret or env var names in the response", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq({ token: "wrong" }));
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("HEALTH_CHECK_SECRET");
  });
});

describe("GET /api/health — authorised + healthy", () => {
  it("returns 200 { status: 'ok', timestamp } when KV + D1 are reachable", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq({ token: SECRET }));
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; timestamp: string };
    expect(body.status).toBe("ok");
    expect(typeof body.timestamp).toBe("string");
    expect(Object.keys(body).sort()).toEqual(["status", "timestamp"]);
  });
});

describe("GET /api/health — degraded paths", () => {
  it("returns 503 when KV read comes back empty", async () => {
    env.KV_CACHE.get.mockResolvedValue(null);
    jest.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq({ token: SECRET }));
    expect(res.status).toBe(503);
    expect((await res.json() as { status: string }).status).toBe("degraded");
  });

  it("returns 503 when D1 probe throws — no internal detail leaks", async () => {
    env.DB_CORE._stmt.first.mockRejectedValue(new Error("connection refused to db.internal:5432"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("@/app/api/health/route");
    const res = await GET(makeReq({ token: SECRET }));
    expect(res.status).toBe(503);
    const body = await res.json() as { status: string };
    expect(body.status).toBe("degraded");
    const text = JSON.stringify(body);
    expect(text).not.toContain("connection refused");
    expect(text).not.toContain("db.internal");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("GET /api/health — rate limit", () => {
  it("returns 429 after 10 requests per minute from the same IP", async () => {
    const { GET } = await import("@/app/api/health/route");
    const ip = "10.20.30.40";
    let last;
    for (let i = 0; i < 10; i++) {
      last = await GET(makeReq({ token: SECRET, ip }));
    }
    expect(last?.status).toBe(200);
    const blocked = await GET(makeReq({ token: SECRET, ip }));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toMatch(/^\d+$/);
  });
});

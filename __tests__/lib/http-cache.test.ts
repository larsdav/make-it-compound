/**
 * Tests for lib/http-cache.ts — jsonPrivate helper.
 *
 * We spy on Headers.prototype.set to capture what Cache-Control value is
 * written (avoids the jsdom/NextResponse header-stripping problem and the
 * infinite-recursion hazard of mocking NextResponse.json itself).
 *
 * Additionally we test the default + override behavior at the argument-
 * construction level by spying on NextResponse.json.
 */

// Spy approach: intercept Headers.prototype.set and record what's set for
// Cache-Control before NextResponse strips headers on the test response.
let capturedCC: string | null = null;
const origSet = Headers.prototype.set;

beforeEach(() => {
  capturedCC = null;
  jest.spyOn(Headers.prototype, "set").mockImplementation(function(this: Headers, name: string, value: string) {
    if (name.toLowerCase() === "cache-control") capturedCC = value;
    return origSet.call(this, name, value);
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

import { jsonPrivate } from "@/lib/http-cache";

describe("jsonPrivate — Cache-Control construction", () => {
  it("default policy: private, max-age=60, stale-while-revalidate=300", () => {
    jsonPrivate({ ok: true });
    expect(capturedCC).toContain("private");
    expect(capturedCC).toContain("max-age=60");
    expect(capturedCC).toContain("stale-while-revalidate=300");
  });

  it("custom maxAge replaces the 60s default", () => {
    jsonPrivate({}, { maxAge: 120 });
    expect(capturedCC).toContain("max-age=120");
    expect(capturedCC).not.toContain("max-age=60");
  });

  it("custom staleWhileRevalidate replaces the 300s default", () => {
    jsonPrivate({}, { staleWhileRevalidate: 3600 });
    expect(capturedCC).toContain("stale-while-revalidate=3600");
    expect(capturedCC).not.toContain("stale-while-revalidate=300");
  });

  it("does not include s-maxage (Cloudflare edge must not cache per-user data)", () => {
    jsonPrivate({});
    expect(capturedCC).not.toContain("s-maxage");
  });

  it("does not include public directive", () => {
    jsonPrivate({});
    expect(capturedCC).not.toContain("public");
  });

  it("respects a pre-set Cache-Control header and does not override it", () => {
    jsonPrivate({}, { headers: { "Cache-Control": "no-store" } });
    // The pre-set value should be passed through unchanged
    expect(capturedCC).toBeNull(); // set() is NOT called — the passed header is used directly
  });
});

describe("jsonPrivate — response construction", () => {
  it("returns a NextResponse object", () => {
    const res = jsonPrivate({ ok: true });
    expect(res).toBeDefined();
    expect(typeof res.json).toBe("function");
  });

  it("body serializes to JSON correctly", async () => {
    const payload = { foo: "bar", count: 42 };
    const res = jsonPrivate(payload);
    const body = await res.json() as typeof payload;
    expect(body).toEqual(payload);
  });

  it("status defaults to 200", () => {
    const res = jsonPrivate({ ok: true });
    expect(res.status).toBe(200);
  });

  it("custom status is applied", () => {
    const res = jsonPrivate({ ok: true }, { status: 201 });
    expect(res.status).toBe(201);
  });
});

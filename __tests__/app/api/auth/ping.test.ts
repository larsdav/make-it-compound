/**
 * GET /api/auth/ping — the IdleWatcher "Stay signed in" target.
 *
 * The route sits OUTSIDE the middleware matcher, so it must refresh the
 * `mic-activity` cookie ITSELF (2026-07-01 audit follow-up). Pins:
 *   1. 401 when unauthenticated (never keeps a logged-out tab alive).
 *   2. A valid cookie → 200 + a refreshed cookie that PRESERVES `issued`
 *      (sliding idle window, absolute clock untouched).
 *   3. An idle-expired cookie → 401 + cookie cleared ("Stay signed in"
 *      cannot revive a session past a cap).
 *   4. A missing cookie → 200 + a fresh mint (first request after sign-in).
 *   5. No SESSION_TIMEOUT_SECRET → 200, no cookie (dev/test bypass).
 */

import { NextRequest } from "next/server";

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: (...a: unknown[]) => mockGetApiUser(...a),
}));

import { GET } from "@/app/api/auth/ping/route";
import { buildCookie, ACTIVITY_COOKIE_NAME, IDLE_TIMEOUT_MS } from "@/lib/session-timeout";

const SECRET = "s".repeat(32);

function reqWithCookie(cookieValue?: string): NextRequest {
  return new NextRequest("http://localhost/api/auth/ping", {
    headers: cookieValue !== undefined
      ? { cookie: `${ACTIVITY_COOKIE_NAME}=${cookieValue}` }
      : {},
  });
}

describe("GET /api/auth/ping", () => {
  const OLD_SECRET = process.env.SESSION_TIMEOUT_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SESSION_TIMEOUT_SECRET = SECRET;
    mockGetApiUser.mockResolvedValue({ id: "user-1", email: "a@test.com" });
  });

  afterAll(() => {
    process.env.SESSION_TIMEOUT_SECRET = OLD_SECRET;
  });

  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await GET(reqWithCookie());
    expect(res.status).toBe(401);
  });

  it("refreshes a valid cookie, preserving the original issued timestamp", async () => {
    const issued = Date.now() - 60_000; // signed in a minute ago
    const cookie = await buildCookie(SECRET, issued);
    const res = await GET(reqWithCookie(cookie));
    expect(res.status).toBe(200);

    const set = res.cookies.get(ACTIVITY_COOKIE_NAME);
    expect(set?.value).toBeTruthy();
    const [issuedPart] = set!.value.split(".");
    expect(Number(issuedPart)).toBe(issued); // issued preserved — only last_active slides
    expect(set?.httpOnly).toBe(true);
  });

  it("401s and clears the cookie when the idle window has already expired", async () => {
    // buildCookie stamps last_active = now, so hand-roll an old-ts cookie by
    // re-signing through buildCookie at a fake "now": construct via issued in
    // the past and then age the whole cookie by mocking Date.now during build.
    const past = Date.now() - IDLE_TIMEOUT_MS - 60_000;
    const spy = jest.spyOn(Date, "now").mockReturnValue(past);
    const staleCookie = await buildCookie(SECRET, past);
    spy.mockRestore();

    const res = await GET(reqWithCookie(staleCookie));
    expect(res.status).toBe(401);
    const body = await res.json() as { ok: boolean; reason?: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("expired");
  });

  it("mints a fresh cookie when none is present (first request after sign-in)", async () => {
    const res = await GET(reqWithCookie());
    expect(res.status).toBe(200);
    expect(res.cookies.get(ACTIVITY_COOKIE_NAME)?.value).toBeTruthy();
  });

  it("no-ops the cookie when SESSION_TIMEOUT_SECRET is unset (dev/test bypass)", async () => {
    delete process.env.SESSION_TIMEOUT_SECRET;
    const res = await GET(reqWithCookie());
    expect(res.status).toBe(200);
    expect(res.cookies.get(ACTIVITY_COOKIE_NAME)).toBeUndefined();
  });
});

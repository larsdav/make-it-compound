/**
 * Tests for lib/session-timeout.ts — HMAC-signed idle/absolute session cookie.
 * Pure async functions: no env, no DB, no network.
 */

import {
  checkAndRefreshActivity,
  buildCookie,
  ACTIVITY_COOKIE_NAME,
  IDLE_TIMEOUT_MS,
  MAX_SESSION_MS,
} from "@/lib/session-timeout";

const SECRET = "test-session-timeout-secret-32chars!";

describe("buildCookie", () => {
  it("returns a 3-part dot-separated string (issued.ts.sig)", async () => {
    const cookie = await buildCookie(SECRET);
    const parts  = cookie.split(".");
    expect(parts).toHaveLength(3);
  });

  it("issued timestamp is a recent number (within 2s of now)", async () => {
    const before = Date.now();
    const cookie = await buildCookie(SECRET);
    const issued = parseInt(cookie.split(".")[0]!, 10);
    expect(issued).toBeGreaterThanOrEqual(before - 50);
    expect(issued).toBeLessThanOrEqual(Date.now() + 50);
  });

  it("preserves the issued timestamp when passed explicitly", async () => {
    const fixedIssued = 1_700_000_000_000;
    const cookie = await buildCookie(SECRET, fixedIssued);
    const parts  = cookie.split(".");
    expect(parseInt(parts[0]!, 10)).toBe(fixedIssued);
  });

  it("two cookies built at the same issued time have different ts (last_active refreshed)", async () => {
    const fixedIssued = Date.now() - 10_000;
    const c1 = await buildCookie(SECRET, fixedIssued);
    await new Promise((r) => setTimeout(r, 2)); // tiny gap
    const c2 = await buildCookie(SECRET, fixedIssued);
    const ts1 = parseInt(c1.split(".")[1]!, 10);
    const ts2 = parseInt(c2.split(".")[1]!, 10);
    // ts (last_active) advances; issued stays the same
    expect(parseInt(c1.split(".")[0]!, 10)).toBe(parseInt(c2.split(".")[0]!, 10));
    expect(ts2).toBeGreaterThanOrEqual(ts1);
  });
});

describe("checkAndRefreshActivity", () => {
  it("bypasses check and returns valid:true when secret is undefined", async () => {
    const result = await checkAndRefreshActivity("any-cookie", undefined);
    expect(result.valid).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it("returns valid:false reason:missing when cookieValue is undefined (no secret bypass)", async () => {
    const result = await checkAndRefreshActivity(undefined, SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("missing");
    // Should still provide a new cookie for the response to issue
    expect(result.newCookie).toBeTruthy();
  });

  it("returns valid:false reason:malformed for a 2-part cookie (legacy format)", async () => {
    const result = await checkAndRefreshActivity("12345.abc", SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("malformed");
  });

  it("returns valid:false reason:malformed for non-numeric issued/ts", async () => {
    const result = await checkAndRefreshActivity("abc.xyz.sig", SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("malformed");
  });

  it("returns valid:false reason:bad_signature when HMAC does not match", async () => {
    const legit = await buildCookie(SECRET);
    const [issued, ts] = legit.split(".");
    const tampered = `${issued}.${ts}.badbadsig`;
    const result = await checkAndRefreshActivity(tampered, SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("bad_signature");
  });

  it("returns valid:false reason:bad_signature when signed with a different secret", async () => {
    const cookie = await buildCookie("wrong-secret");
    const result = await checkAndRefreshActivity(cookie, SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("bad_signature");
  });

  it("returns valid:true + newCookie for a fresh, correctly signed cookie", async () => {
    const cookie = await buildCookie(SECRET);
    const result = await checkAndRefreshActivity(cookie, SECRET);
    expect(result.valid).toBe(true);
    expect(result.newCookie).toBeTruthy();
  });

  it("refreshed cookie preserves the original issued timestamp", async () => {
    const cookie = await buildCookie(SECRET);
    const originalIssued = parseInt(cookie.split(".")[0]!, 10);
    const result = await checkAndRefreshActivity(cookie, SECRET);
    const refreshedIssued = parseInt(result.newCookie!.split(".")[0]!, 10);
    expect(refreshedIssued).toBe(originalIssued);
  });

  it("returns valid:false reason:expired when last_active is older than IDLE_TIMEOUT_MS", async () => {
    // Build a cookie with ts well past the idle window
    const now       = Date.now();
    const staleTs   = now - IDLE_TIMEOUT_MS - 1000;
    const issuedStr = String(staleTs);
    const tsStr     = String(staleTs);
    // We need a real HMAC for this — build a valid one then swap the ts
    // by using buildCookie internals indirectly: build with a fixed issued
    // that places both issued and ts in the stale zone.
    // Re-sign with correct HMAC by constructing via buildCookie helpers.
    // The cookie `buildCookie(secret, issued)` sets ts=now, so we can't
    // directly forge a stale ts. Instead we sign manually using the same
    // algorithm as the source file.
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${issuedStr}.${tsStr}`));
    const sigHex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
    const staleCookie = `${issuedStr}.${tsStr}.${sigHex}`;
    const result = await checkAndRefreshActivity(staleCookie, SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("expired");
  });

  it("returns valid:false reason:max_session when issued is older than MAX_SESSION_MS", async () => {
    const now       = Date.now();
    const oldIssued = now - MAX_SESSION_MS - 1000;
    const tsStr     = String(now); // last_active is fresh (not idle-expired)
    const issuedStr = String(oldIssued);
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${issuedStr}.${tsStr}`));
    const sigHex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
    const oldCookie = `${issuedStr}.${tsStr}.${sigHex}`;
    const result = await checkAndRefreshActivity(oldCookie, SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("max_session");
  });
});

// Sign an arbitrary issued/ts pair with the module's HMAC algorithm so tests
// can forge cookies the public buildCookie() can't produce (stale ts, etc.).
async function signCookie(secret: string, issuedMs: number, tsMs: number): Promise<string> {
  const issuedStr = String(issuedMs);
  const tsStr     = String(tsMs);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${issuedStr}.${tsStr}`));
  const sigHex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${issuedStr}.${tsStr}.${sigHex}`;
}

// ── Absolute-cap anchor (AUTH-2) ─────────────────────────────────────────────
// The middleware passes the session's true sign-in time (from the verified
// JWT's amr claims) as a third argument. These tests are the genuinely
// adversarial set: a client that deletes or corrupts its own `mic-activity`
// cookie must NOT be able to reset the 12h absolute ceiling.
describe("checkAndRefreshActivity with a session-start anchor", () => {
  it("missing cookie + anchor under the cap → mints a cookie ANCHORED at the session start, not now", async () => {
    const anchor = Date.now() - 60 * 60 * 1000; // signed in 1h ago
    const result = await checkAndRefreshActivity(undefined, SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("missing");
    expect(result.newCookie).toBeTruthy();
    // The re-minted issued is the ORIGINAL session start — deleting the
    // cookie gained the client nothing on the absolute clock.
    expect(parseInt(result.newCookie!.split(".")[0]!, 10)).toBe(anchor);
  });

  it("ADVERSARIAL: deleting the cookie on a session past the 12h cap → max_session redirect, no fresh cookie", async () => {
    const anchor = Date.now() - MAX_SESSION_MS - 1000;
    const result = await checkAndRefreshActivity(undefined, SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("max_session");
    expect(result.newCookie).toBeUndefined();
  });

  it("ADVERSARIAL: a fresh-issued cookie (e.g. minted during an un-anchored request) is still capped by the anchor", async () => {
    // Cookie claims the session started just now, but the verified JWT says
    // the session is >12h old — the anchor is authoritative.
    const cookie = await buildCookie(SECRET); // issued = now
    const anchor = Date.now() - MAX_SESSION_MS - 1000;
    const result = await checkAndRefreshActivity(cookie, SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("max_session");
  });

  it("ADVERSARIAL: a deliberately malformed cookie past the cap → max_session, not a fresh mint", async () => {
    const anchor = Date.now() - MAX_SESSION_MS - 1000;
    const result = await checkAndRefreshActivity("garbage", SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("max_session");
    expect(result.newCookie).toBeUndefined();
  });

  it("valid cookie + anchor → refreshed cookie re-anchors issued to the session start", async () => {
    const anchor = Date.now() - 30 * 60 * 1000;
    const cookie = await buildCookie(SECRET); // issued = now (later than anchor)
    const result = await checkAndRefreshActivity(cookie, SECRET, anchor);
    expect(result.valid).toBe(true);
    expect(parseInt(result.newCookie!.split(".")[0]!, 10)).toBe(anchor);
  });

  it("re-login with a stale cookie: anchor from the NEW session wins over an over-cap cookie issued", async () => {
    // User re-authenticated 1h ago (fresh anchor) but the jar still holds a
    // cookie from the previous session issued 13h ago. A re-auth is exactly
    // the event that legitimately restarts the absolute clock.
    const now       = Date.now();
    const oldIssued = now - MAX_SESSION_MS - 60 * 60 * 1000;
    const cookie    = await signCookie(SECRET, oldIssued, now);
    const anchor    = now - 60 * 60 * 1000;
    const result = await checkAndRefreshActivity(cookie, SECRET, anchor);
    expect(result.valid).toBe(true);
    expect(parseInt(result.newCookie!.split(".")[0]!, 10)).toBe(anchor);
  });

  it("idle expiry still fires with a fresh anchor (anchor governs only the absolute cap)", async () => {
    const now    = Date.now();
    const anchor = now - 3 * 60 * 60 * 1000;                    // session 3h old — under 12h
    const cookie = await signCookie(SECRET, anchor, now - IDLE_TIMEOUT_MS - 1000); // idle 2h+
    const result = await checkAndRefreshActivity(cookie, SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("expired");
  });

  it("bad_signature still rejects with an under-cap anchor (tamper beats mint)", async () => {
    const anchor = Date.now() - 60 * 60 * 1000;
    const legit  = await buildCookie(SECRET);
    const [issued, ts] = legit.split(".");
    const result = await checkAndRefreshActivity(`${issued}.${ts}.badbadsig`, SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("bad_signature");
    expect(result.newCookie).toBeUndefined();
  });

  it("malformed cookie under the cap → re-mints ANCHORED at the session start", async () => {
    const anchor = Date.now() - 60 * 60 * 1000;
    const result = await checkAndRefreshActivity("12345.abc", SECRET, anchor);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("malformed");
    expect(result.newCookie).toBeTruthy();
    expect(parseInt(result.newCookie!.split(".")[0]!, 10)).toBe(anchor);
  });

  it("malformed cookie without an anchor → re-mints with issued≈now (legacy fallback)", async () => {
    const before = Date.now();
    const result = await checkAndRefreshActivity("12345.abc", SECRET);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("malformed");
    const issued = parseInt(result.newCookie!.split(".")[0]!, 10);
    expect(issued).toBeGreaterThanOrEqual(before - 50);
    expect(issued).toBeLessThanOrEqual(Date.now() + 50);
  });

  it("missing cookie without an anchor keeps the legacy issued≈now mint (slow-path availability)", async () => {
    const before = Date.now();
    const result = await checkAndRefreshActivity(undefined, SECRET, null);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("missing");
    const issued = parseInt(result.newCookie!.split(".")[0]!, 10);
    expect(issued).toBeGreaterThanOrEqual(before - 50);
    expect(issued).toBeLessThanOrEqual(Date.now() + 50);
  });

  it("treats a non-finite/zero/negative anchor as absent", async () => {
    for (const bogus of [NaN, 0, -1, Infinity]) {
      const result = await checkAndRefreshActivity(undefined, SECRET, bogus);
      expect(result.valid).toBe(false);
      expect(result.reason).toBe("missing");
      expect(result.newCookie).toBeTruthy();
    }
  });
});

describe("exported constants", () => {
  it("ACTIVITY_COOKIE_NAME is mic-activity", () => {
    expect(ACTIVITY_COOKIE_NAME).toBe("mic-activity");
  });

  it("IDLE_TIMEOUT_MS is 2 hours", () => {
    expect(IDLE_TIMEOUT_MS).toBe(2 * 60 * 60 * 1000);
  });

  it("MAX_SESSION_MS is 12 hours", () => {
    expect(MAX_SESSION_MS).toBe(12 * 60 * 60 * 1000);
  });
});

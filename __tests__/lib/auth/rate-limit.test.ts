/**
 * Supabase auth rate-limit parsing + the copy built from it.
 *
 * Why pinned: the auth actions used to return Supabase's own message straight
 * to the user — "For security purposes, you can only request this after 41
 * seconds" (their voice) or, for a plain 429, the bare "email rate limit
 * exceeded" (provider jargon, no guidance, and it advertises that the limit is
 * on our mail sending). The retry window was already parsed into a
 * `retryAfterSec` field that NOTHING rendered, so the precision was paid for
 * and discarded. These tests lock in the replacement: our copy, their numbers,
 * and a safe fallback when they don't give one.
 */

import { parseRetryAfterSeconds, isSupabaseRateLimitError } from "@/lib/auth/rate-limit";
import { authRateLimitMessage, AUTH_ERRORS } from "@/lib/errors/messages";

describe("parseRetryAfterSeconds", () => {
  it("reads the seconds Supabase states in prose", () => {
    expect(parseRetryAfterSeconds("For security purposes, you can only request this after 41 seconds")).toBe(41);
    expect(parseRetryAfterSeconds("try again after 1 second")).toBe(1);
  });

  it("converts a minutes-phrased window to seconds", () => {
    expect(parseRetryAfterSeconds("please retry after 2 minutes")).toBe(120);
    expect(parseRetryAfterSeconds("retry after 1 minute")).toBe(60);
  });

  it("prefers seconds when a message mentions both", () => {
    expect(parseRetryAfterSeconds("wait 30 seconds, up to 5 minutes under load")).toBe(30);
  });

  it("returns null when there is no window to read", () => {
    // The real 429 body — this is the case that produced a bare, useless string.
    expect(parseRetryAfterSeconds("email rate limit exceeded")).toBeNull();
    expect(parseRetryAfterSeconds("")).toBeNull();
    expect(parseRetryAfterSeconds(null)).toBeNull();
    expect(parseRetryAfterSeconds(undefined)).toBeNull();
  });
});

describe("isSupabaseRateLimitError", () => {
  it("recognises all three signals Supabase uses", () => {
    expect(isSupabaseRateLimitError({ status: 429 })).toBe(true);
    expect(isSupabaseRateLimitError({ code: "over_email_send_rate_limit" })).toBe(true);
    expect(isSupabaseRateLimitError({ code: "over_request_rate_limit" })).toBe(true);
    expect(isSupabaseRateLimitError({ message: "For security purposes, wait 41 seconds" })).toBe(true);
  });

  it("does not misclassify ordinary auth failures", () => {
    expect(isSupabaseRateLimitError({ status: 400, message: "Invalid login credentials" })).toBe(false);
    expect(isSupabaseRateLimitError(null)).toBe(false);
    expect(isSupabaseRateLimitError(undefined)).toBe(false);
    expect(isSupabaseRateLimitError("429")).toBe(false);
  });
});

describe("authRateLimitMessage", () => {
  it("states the exact wait when Supabase gave one", () => {
    expect(authRateLimitMessage(41)).toBe("Too many attempts. Try again in 41 seconds.");
    expect(authRateLimitMessage(1)).toBe("Too many attempts. Try again in 1 second.");
  });

  it("rounds up to whole minutes past a minute", () => {
    expect(authRateLimitMessage(60)).toBe("Too many attempts. Try again in 1 minute.");
    expect(authRateLimitMessage(90)).toBe("Too many attempts. Try again in 2 minutes.");
  });

  it("falls back to the constant when there is no window", () => {
    expect(authRateLimitMessage(null)).toBe(AUTH_ERRORS.tooManySends);
    expect(authRateLimitMessage(undefined)).toBe(AUTH_ERRORS.tooManySends);
    expect(authRateLimitMessage(0)).toBe(AUTH_ERRORS.tooManySends);
    expect(authRateLimitMessage(-5)).toBe(AUTH_ERRORS.tooManySends);
  });

  it("never emits Supabase's phrasing", () => {
    for (const sec of [null, 0, 1, 41, 60, 90, 3600]) {
      const copy = authRateLimitMessage(sec);
      expect(copy).not.toMatch(/for security purposes/i);
      expect(copy).not.toMatch(/rate limit/i);
    }
  });

  it("end-to-end: a real Supabase message becomes our copy with their number", () => {
    const supabase = { status: 429, message: "For security purposes, you can only request this after 41 seconds" };
    expect(isSupabaseRateLimitError(supabase)).toBe(true);
    expect(authRateLimitMessage(parseRetryAfterSeconds(supabase.message)))
      .toBe("Too many attempts. Try again in 41 seconds.");
  });
});

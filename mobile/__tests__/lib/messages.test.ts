/**
 * lib/errors/messages — the user-facing error-copy contract: a stable `code`
 * slug maps to constant copy, unknown codes fall back by HTTP class, network
 * failures read as connectivity, and a raw server message NEVER reaches the
 * user (the web rule "log detail, return a constant", mirrored on mobile).
 */

import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/api";
import { CODE_MESSAGES, GENERIC_ERRORS, messageForError } from "../../lib/errors/messages";

vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0" } } }));
vi.mock("../../lib/supabase", () => ({
  getAccessToken: vi.fn().mockResolvedValue("test-token"),
}));

describe("messageForError", () => {
  it("maps stable code slugs the app branches on to their copy", () => {
    // Load-bearing slugs (mobile contract — the server never renames these).
    expect(messageForError(new ApiError(409, "insufficient", "raw"))).toBe(
      CODE_MESSAGES.insufficient,
    );
    expect(messageForError(new ApiError(402, "plus_required", "raw"))).toBe(
      CODE_MESSAGES.plus_required,
    );
    expect(messageForError(new ApiError(409, "income_synced", "raw"))).toBe(
      CODE_MESSAGES.income_synced,
    );
    expect(messageForError(new ApiError(403, "account_cap_reached", "raw"))).toBe(
      CODE_MESSAGES.account_cap_reached,
    );
    expect(messageForError(new ApiError(403, "owner_only", "raw"))).toBe(
      CODE_MESSAGES.owner_only,
    );
  });

  it("code copy wins over the HTTP-class fallback", () => {
    // 403 with a mapped code gets the code's copy, not noPermission.
    expect(messageForError(new ApiError(403, "coach_controls_method", "raw"))).toBe(
      CODE_MESSAGES.coach_controls_method,
    );
  });

  it("falls back by HTTP class for an unmapped code", () => {
    expect(messageForError(new ApiError(401, "unknown_slug", "raw"))).toBe(
      GENERIC_ERRORS.sessionExpired,
    );
    expect(messageForError(new ApiError(403, "unknown_slug", "raw"))).toBe(
      GENERIC_ERRORS.noPermission,
    );
    expect(messageForError(new ApiError(404, "unknown_slug", "raw"))).toBe(
      GENERIC_ERRORS.notFound,
    );
    expect(messageForError(new ApiError(429, "unknown_slug", "raw"))).toBe(
      GENERIC_ERRORS.rateLimited,
    );
    expect(messageForError(new ApiError(500, "unknown_slug", "raw"))).toBe(
      GENERIC_ERRORS.fallback,
    );
  });

  it("NEVER surfaces the raw server message or the code slug", () => {
    const raw = "D1_ERROR: no such column: sq_lite_internal";
    const shown = messageForError(new ApiError(500, "weird_new_code", raw));
    expect(shown).not.toContain(raw);
    expect(shown).not.toContain("weird_new_code");
    expect(shown).toBe(GENERIC_ERRORS.fallback);
  });

  it("reads a fetch TypeError (dead connection) as a network problem", () => {
    expect(messageForError(new TypeError("Network request failed"))).toBe(
      GENERIC_ERRORS.network,
    );
  });

  it("falls back for anything unrecognized", () => {
    expect(messageForError(new Error("boom"))).toBe(GENERIC_ERRORS.fallback);
    expect(messageForError("boom")).toBe(GENERIC_ERRORS.fallback);
    expect(messageForError(undefined)).toBe(GENERIC_ERRORS.fallback);
  });

  it("every CODE_MESSAGES entry is real display copy, not a slug", () => {
    for (const [code, copy] of Object.entries(CODE_MESSAGES)) {
      expect(copy, code).toMatch(/[A-Z]/); // sentence-cased prose
      expect(copy, code).not.toContain("_"); // never a slug leaking through
    }
  });
});

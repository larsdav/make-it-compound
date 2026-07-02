/**
 * lib/session-follow — the live-session "follow the coach" path allowlist.
 * This is a SECURITY boundary: the path arrives over the realtime socket, so
 * a compromised payload must never be able to navigate the client anywhere
 * but the enumerated /app screens. Exact match only — no prefixes, no
 * normalization.
 */

import { describe, expect, it } from "vitest";

import { SESSION_FOLLOW_PATHS, sessionFollowHref } from "../../lib/session-follow";

describe("sessionFollowHref", () => {
  it("maps every allowlisted web path to its mobile href", () => {
    expect(sessionFollowHref("/app")).toBe("/(app)/");
    expect(sessionFollowHref("/app/budget")).toBe("/(app)/budget");
    expect(sessionFollowHref("/app/transactions")).toBe("/(app)/transactions");
    expect(sessionFollowHref("/app/goals")).toBe("/(app)/goals");
    expect(sessionFollowHref("/app/bills")).toBe("/(app)/bills");
    expect(sessionFollowHref("/app/reports")).toBe("/(app)/reports");
    expect(sessionFollowHref("/app/analytics")).toBe("/(app)/analytics");
    expect(sessionFollowHref("/app/forecast")).toBe("/(app)/forecast");
  });

  it("every allowlist target stays inside the (app) zone", () => {
    for (const href of Object.values(SESSION_FOLLOW_PATHS)) {
      expect(href.startsWith("/(app)")).toBe(true);
    }
  });

  it("rejects external URLs and other zones", () => {
    expect(sessionFollowHref("https://evil.example.com")).toBeNull();
    expect(sessionFollowHref("compound://admin")).toBeNull();
    expect(sessionFollowHref("/admin")).toBeNull();
    expect(sessionFollowHref("/coach/clients/abc")).toBeNull();
    expect(sessionFollowHref("/signup")).toBeNull();
  });

  it("rejects unlisted /app screens (settings, security, deletion…)", () => {
    expect(sessionFollowHref("/app/settings")).toBeNull();
    expect(sessionFollowHref("/app/settings/delete-account")).toBeNull();
    expect(sessionFollowHref("/app/settings/security")).toBeNull();
  });

  it("rejects lookalikes — no prefix match, traversal, query, or case games", () => {
    expect(sessionFollowHref("/app/budget/../settings")).toBeNull();
    expect(sessionFollowHref("/app/budget?x=1")).toBeNull();
    expect(sessionFollowHref("/app/budget/")).toBeNull();
    expect(sessionFollowHref("/App/Budget")).toBeNull();
    expect(sessionFollowHref(" /app/budget")).toBeNull();
    expect(sessionFollowHref("/app/budgets")).toBeNull();
  });

  it("stays put on a missing path", () => {
    expect(sessionFollowHref(null)).toBeNull();
    expect(sessionFollowHref(undefined)).toBeNull();
    expect(sessionFollowHref("")).toBeNull();
  });
});

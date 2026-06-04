/**
 * Tests for lib/coach/slug.ts.
 *
 * The validator is a pure function — exercised exhaustively here so the
 * UI mirror in PublicSlugCard never drifts.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { validateSlug, claimSlug, getPublicCoachBySlug } from "@/lib/coach/slug";

describe("validateSlug", () => {
  it.each([
    ["pat-jones", true],
    ["abc",       true],
    ["a1b2c3",    true],
    ["a-b-c",     true],
    ["pat-jones-coaching", true],
  ])("accepts %s", (slug, expected) => {
    expect(validateSlug(slug).ok).toBe(expected);
  });

  it.each([
    ["ab",            "too short"],
    ["",              "empty"],
    ["a".repeat(33),  "too long"],
    ["Pat-Jones",     "uppercase"],
    ["pat_jones",     "underscore"],
    ["pat.jones",     "dot"],
    ["-leading",      "leading dash"],
    ["trailing-",     "trailing dash"],
    ["double--dash",  "double dash"],
    ["admin",         "reserved"],
    ["api",           "reserved"],
    ["login",         "reserved"],
    ["compound",      "reserved"],
  ])("rejects %s (%s)", (slug) => {
    expect(validateSlug(slug).ok).toBe(false);
  });

  it("provides a useful error message for double-dash", () => {
    const r = validateSlug("a--b");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/double/i);
  });
});

describe("claimSlug", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  });

  it("rejects invalid slugs without touching the DB", async () => {
    const r = await claimSlug("c-1", "Bad-Slug");
    expect(r.ok).toBe(false);
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects a slug already held by another coach", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ id: "other-coach" });
    const r = await claimSlug("c-1", "pat-jones");
    expect(r).toEqual({ ok: false, error: "That slug is taken" });
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("allows the same coach to re-set their own slug (idempotent)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ id: "c-1" });
    const r = await claimSlug("c-1", "pat-jones");
    expect(r).toEqual({ ok: true, slug: "pat-jones" });
    expect(env.DB_CORE._stmt.run).toHaveBeenCalled();
  });

  it("lowercases + trims before writing", async () => {
    await claimSlug("c-1", "  pat-jones  ");
    expect(env.DB_CORE._stmt.bind).toHaveBeenLastCalledWith("pat-jones", "c-1");
  });

  it("translates SQLite UNIQUE constraint errors into a user-readable message", async () => {
    // Simulate the race: SELECT sees nobody, but the partial unique index
    // rejects our UPDATE because another coach won the race in the meantime.
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    env.DB_CORE._stmt.run.mockRejectedValueOnce(new Error("D1_ERROR: UNIQUE constraint failed: coach_profiles.public_slug"));
    const r = await claimSlug("c-1", "pat-jones");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/just claimed/i);
  });
});

describe("getPublicCoachBySlug", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns null when the slug doesn't exist", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    const r = await getPublicCoachBySlug("nope");
    expect(r).toBeNull();
  });

  it("returns null when the coach is not approved (anti-enumeration via 404)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: "c-1", display_name: "Pat",
      short_bio: null, bio: null, website: null, booking_url: null, avatar_r2_key: null,
      specialties: "[]", is_accepting_clients: 1,
      application_status: "pending",
      coach_connection_code: "MIC-XXXXXX",
    });
    const r = await getPublicCoachBySlug("pat-jones");
    expect(r).toBeNull();
  });

  it("returns the coach with acceptingClients=false when acceptance is paused (soft page, not 404)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: "c-1", display_name: "Pat",
      short_bio: null, bio: null, website: null, booking_url: null, avatar_r2_key: null,
      specialties: "[]", is_accepting_clients: 0,
      application_status: "approved",
      coach_connection_code: "MIC-XXXXXX",
    });
    const r = await getPublicCoachBySlug("pat-jones");
    expect(r).not.toBeNull();
    expect(r?.acceptingClients).toBe(false);
  });

  it("returns mapped data + parses specialties JSON when approved & accepting", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: "c-1", display_name: "Pat Jones",
      short_bio: "Helps families budget", bio: "Longer bio",
      website: "https://example.com", booking_url: "https://cal.com/pat",
      avatar_r2_key: "coach-avatars/abc.webp",
      specialties: JSON.stringify(["budgeting", "debt"]),
      is_accepting_clients: 1,
      application_status: "approved",
      coach_connection_code: "MIC-XXXXXX",
    });
    const r = await getPublicCoachBySlug("pat-jones");
    expect(r).toEqual({
      coachId: "c-1",
      displayName: "Pat Jones",
      shortBio: "Helps families budget",
      bio: "Longer bio",
      website: "https://example.com",
      bookingUrl: "https://cal.com/pat",
      avatarR2Key: "coach-avatars/abc.webp",
      specialties: ["budgeting", "debt"],
      connectionCode: "MIC-XXXXXX",
      acceptingClients: true,
    });
  });

  it("tolerates malformed specialties JSON without crashing", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: "c-1", display_name: "Pat",
      short_bio: null, bio: null, website: null, booking_url: null, avatar_r2_key: null,
      specialties: "not json",
      is_accepting_clients: 1,
      application_status: "approved",
      coach_connection_code: "MIC-XXXXXX",
    });
    const r = await getPublicCoachBySlug("pat-jones");
    expect(r?.specialties).toEqual([]);
  });
});

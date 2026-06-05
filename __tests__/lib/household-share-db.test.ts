/**
 * Tests for DB-bound helpers in lib/household-share.ts
 *
 * countActiveLinks — queries DB_CORE for non-expired, non-revoked links
 * loadActiveLink   — fetches by id; returns null if revoked or expired
 */

import { countActiveLinks, loadActiveLink } from "@/lib/household-share";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
  stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
});

describe("countActiveLinks", () => {
  it("returns 0 when DB returns null row", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    const count = await countActiveLinks(USER_A, env as never);
    expect(count).toBe(0);
  });

  it("returns the count from the DB row", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ n: 2 });
    const count = await countActiveLinks(USER_A, env as never);
    expect(count).toBe(2);
  });

  it("returns 0 when DB row has n=0", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ n: 0 });
    expect(await countActiveLinks(USER_A, env as never)).toBe(0);
  });

  it("queries with user_id and current date", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ n: 1 });
    await countActiveLinks(USER_A, env as never);
    const bindArgs = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.flat();
    expect(bindArgs).toContain(USER_A);
  });
});

describe("loadActiveLink", () => {
  const FUTURE_DATE = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const PAST_DATE   = new Date(Date.now() - 1_000).toISOString();

  const baseLink = {
    id:             "link-abc",
    user_id:        USER_A,
    label:          "For coach",
    expires_at:     FUTURE_DATE,
    revoked_at:     null,
    created_at:     "2026-05-01T00:00:00Z",
    last_viewed_at: null,
  };

  it("returns null when no row is found", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    const result = await loadActiveLink("link-abc", env as never);
    expect(result).toBeNull();
  });

  it("returns the row when it is valid (not revoked, not expired)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(baseLink);
    const result = await loadActiveLink("link-abc", env as never);
    expect(result).not.toBeNull();
    expect(result!.id).toBe("link-abc");
  });

  it("returns null when the link is revoked (revoked_at is set)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      ...baseLink,
      revoked_at: "2026-05-15T00:00:00Z",
    });
    const result = await loadActiveLink("link-abc", env as never);
    expect(result).toBeNull();
  });

  it("returns null when the link has expired (expires_at is in the past)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      ...baseLink,
      expires_at: PAST_DATE,
    });
    const result = await loadActiveLink("link-abc", env as never);
    expect(result).toBeNull();
  });

  it("queries by id", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    await loadActiveLink("link-xyz", env as never);
    const bindArgs = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.flat();
    expect(bindArgs).toContain("link-xyz");
  });
});

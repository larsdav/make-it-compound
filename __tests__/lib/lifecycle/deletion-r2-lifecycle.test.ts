/**
 * Tests for deleteUserR2Objects (lib/lifecycle/deletion.ts) — R2 erasure
 * completeness on account deletion.
 *
 * Regressions guarded here:
 *   • LIFE #13 — the cancelled-coach session-notes archive
 *     (archives/session-notes/<coachId>/, PRIVATE bucket) must be swept, or the
 *     encrypted client-financial-discussion notes survive account deletion.
 *   • LIFE #33 — the coach brand-logo object
 *     (coach-brand-logos/<coachId>-<ts>.webp, PUBLIC bucket,
 *     coach_profiles.brand_logo_r2_key) must be deleted, or it lingers
 *     publicly-fetchable after the coach's account is erased.
 *
 * Both prefixes/keys must also be registered in USER_DATA_LOCATIONS (the single
 * source of truth for "where user data lives").
 */

import { createMockEnv, mockR2 } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv() as ReturnType<typeof createMockEnv> & {
  R2_PRIVATE: ReturnType<typeof mockR2>;
};
env.R2_PRIVATE = mockR2();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// deletion.ts statically imports these; mirror deletion.test.ts's proven mock
// set so module load never pulls real server-only code. deleteUserR2Objects
// itself touches none of them — it only reads DB_CORE + sweeps R2 / R2_PRIVATE.
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({ auth: { admin: {} } }),
}));
jest.mock("@/lib/plaid/revoke", () => ({
  revokeAllUserPlaidItems: jest.fn(async () => ({ attempted: 0, revoked: 0, failed: 0 })),
}));
jest.mock("@/lib/email", () => ({
  sendDeletionScheduledEmail: jest.fn(async () => undefined),
  sendDeletionCompletedEmail: jest.fn(async () => undefined),
}));
jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));
jest.mock("@/lib/billing", () => ({ getBillingProvider: jest.fn() }));

import { deleteUserR2Objects } from "@/lib/lifecycle/deletion";
import { USER_DATA_LOCATIONS } from "@/lib/lifecycle/user-data-registry";

// ── DB_CORE mailbox for the single-key SELECTs ────────────────────────────────
let profileRow: { avatar_r2_key: string | null } | null = null;
let coachProfileRow: { avatar_r2_key: string | null; brand_logo_r2_key: string | null } | null = null;

// { prefix → object keys } returned by each bucket's list().
let privateObjectsByPrefix: Record<string, string[]> = {};
let publicObjectsByPrefix: Record<string, string[]> = {};

function wireR2(bucket: ReturnType<typeof mockR2>, objectsByPrefix: () => Record<string, string[]>) {
  bucket.list.mockImplementation(async (opts: unknown) => {
    const prefix = (opts as { prefix: string }).prefix;
    return {
      objects: (objectsByPrefix()[prefix] ?? []).map((key) => ({ key })),
      truncated: false,
      delimitedPrefixes: [],
    };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  profileRow = null;
  coachProfileRow = null;
  privateObjectsByPrefix = {};
  publicObjectsByPrefix = {};

  const stmt = env.DB_CORE._stmt;
  let lastSql = "";
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastSql = sql;
    return stmt;
  });
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockImplementation(async () => {
    if (/FROM coach_profiles/.test(lastSql)) return coachProfileRow;
    if (/FROM profiles/.test(lastSql)) return profileRow;
    return null;
  });

  wireR2(env.R2, () => publicObjectsByPrefix);
  wireR2(env.R2_PRIVATE, () => privateObjectsByPrefix);
});

describe("deleteUserR2Objects — session-notes archive sweep (LIFE #13)", () => {
  it("sweeps archives/session-notes/<userId>/ from the PRIVATE bucket", async () => {
    const key = "archives/session-notes/coach-1/notes-1720000000000-0.ndjson.gz";
    privateObjectsByPrefix = { "archives/session-notes/coach-1/": [key] };

    const r = await deleteUserR2Objects("coach-1");

    const privateDeletes = env.R2_PRIVATE.delete.mock.calls.map((c) => c[0]);
    expect(privateDeletes).toContainEqual([key]);
    expect(r.deleted).toBeGreaterThanOrEqual(1);
  });

  it("lists the session-notes prefix on BOTH buckets (private + legacy public)", async () => {
    await deleteUserR2Objects("coach-1");
    const listedPrivate = env.R2_PRIVATE.list.mock.calls.map((c) => (c[0] as { prefix: string }).prefix);
    const listedPublic = env.R2.list.mock.calls.map((c) => (c[0] as { prefix: string }).prefix);
    expect(listedPrivate).toContain("archives/session-notes/coach-1/");
    // Legacy public-bucket sweep for pre-2026-07-01 objects.
    expect(listedPublic).toContain("archives/session-notes/coach-1/");
  });

  it("still sweeps the existing transaction/export/report prefixes (no regression)", async () => {
    await deleteUserR2Objects("coach-1");
    const listedPrivate = env.R2_PRIVATE.list.mock.calls.map((c) => (c[0] as { prefix: string }).prefix);
    expect(listedPrivate).toEqual(
      expect.arrayContaining([
        "archives/transactions/coach-1/",
        "exports/coach-1/",
        "reports/coach-1/",
      ]),
    );
  });
});

describe("deleteUserR2Objects — coach brand-logo single-key delete (LIFE #33)", () => {
  it("deletes coach_profiles.brand_logo_r2_key from the PUBLIC bucket", async () => {
    coachProfileRow = {
      avatar_r2_key: "coach-avatars/coach-1.webp",
      brand_logo_r2_key: "coach-brand-logos/coach-1-1720000000000.webp",
    };
    const r = await deleteUserR2Objects("coach-1");

    const publicDeletes = env.R2.delete.mock.calls.map((c) => c[0]);
    // Both the coach avatar and the brand logo are deleted (single-key path).
    expect(publicDeletes).toContain("coach-avatars/coach-1.webp");
    expect(publicDeletes).toContain("coach-brand-logos/coach-1-1720000000000.webp");
    expect(r.deleted).toBeGreaterThanOrEqual(2);
  });

  it("SELECTs brand_logo_r2_key alongside the avatar key from coach_profiles", async () => {
    await deleteUserR2Objects("coach-1");
    const coachSelect = env.DB_CORE.prepare.mock.calls
      .map((c) => c[0] as string)
      .find((sql) => /FROM coach_profiles/.test(sql));
    expect(coachSelect).toBeDefined();
    expect(coachSelect).toMatch(/brand_logo_r2_key/);
  });

  it("no-op when the coach has no brand logo (null key skipped)", async () => {
    coachProfileRow = { avatar_r2_key: null, brand_logo_r2_key: null };
    profileRow = { avatar_r2_key: null };
    const r = await deleteUserR2Objects("coach-1");
    expect(env.R2.delete).not.toHaveBeenCalled();
    expect(r.deleted).toBe(0);
  });
});

describe("USER_DATA_LOCATIONS registry entries", () => {
  it("registers the session-notes archive prefix as a step-deleted R2 entry (LIFE #13)", () => {
    const entry = USER_DATA_LOCATIONS.find(
      (l) => l.store === "r2" && /session-notes/.test(l.name),
    );
    expect(entry).toBeDefined();
    expect(entry!.deletion).toBe("step");
    expect(entry!.exported).toBe(false);
  });

  it("registers the coach brand-logo object as a step-deleted R2 entry (LIFE #33)", () => {
    const entry = USER_DATA_LOCATIONS.find(
      (l) => l.store === "r2" && /brand[-_]logo/i.test(l.name),
    );
    expect(entry).toBeDefined();
    expect(entry!.deletion).toBe("step");
    expect(entry!.exported).toBe(false);
  });
});

/**
 * Tests for lib/mutations/wrapped-share.ts — the Wrapped public share link.
 *
 *   WHITELIST: the frozen snapshot built from a FULL AnnualWrapped payload
 *   contains ONLY the whitelisted fields — no dollar amounts (…Cents), no
 *   topCategory / category names, nothing user-named.
 *   TOKEN: 64 hex chars (≥ 32 required), crypto-random, unique per call.
 *   CREATE: idempotent while active; blocked (`not_ready`) under
 *   MIN_WRAPPED_MONTHS; inserts a schema-valid frozen snapshot.
 *   REVOKE: stamps revoked_at → loadPublicWrappedSnapshot returns null.
 *   PUBLIC READ: unknown/revoked/malformed → null; unknown keys in a stored
 *   snapshot are STRIPPED (defense in depth).
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";
import type { AnnualWrapped } from "@/lib/reports/annual";
import type { CompoundEnv } from "@/lib/db/env";

const mockEnvRaw = createMockEnv();
const env = mockEnvRaw as unknown as CompoundEnv & ReturnType<typeof createMockEnv>;

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockCompute = jest.fn();
jest.mock("@/lib/reports/annual", () => ({
  computeAnnualWrapped: (...args: unknown[]) => mockCompute(...args),
  MIN_WRAPPED_MONTHS:   3,
  currentWrappedYear:   (now: Date = new Date()) =>
    now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear(),
}));

const mockResolveMethod = jest.fn();
jest.mock("@/lib/budget-methods/resolve", () => ({
  resolveClientBudgetMethod: (...args: unknown[]) => mockResolveMethod(...args),
}));

const mockAudit = jest.fn();
jest.mock("@/lib/audit", () => ({
  auditAction: (...args: unknown[]) => mockAudit(...args),
}));

const mockTrack = jest.fn();
jest.mock("@/lib/analytics/track", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

import {
  buildWrappedShareSnapshot,
  deriveWrappedSuperlatives,
  generateWrappedShareToken,
  createWrappedShare,
  revokeWrappedShare,
  getActiveWrappedShare,
  loadPublicWrappedSnapshot,
  wrappedShareSnapshotSchema,
} from "@/lib/mutations/wrapped-share";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** A FULL AnnualWrapped payload — every sensitive field populated. */
const FULL_WRAPPED: AnnualWrapped = {
  year:                2026,
  monthsActive:        11,
  transactionCount:    1543,
  totalSpentCents:     4_200_000,
  totalIncomeCents:    6_000_000,
  savingsRatePct:      30,
  topCategory:         { name: "Therapy", cents: 340_000 },
  debtPaidCents:       250_000,
  goalsCompletedCount: 2,
  netWorthStartCents:  1_000_000,
  netWorthEndCents:    1_600_000,
  netWorthDeltaCents:  600_000,
  winsCelebrated:      12,
};

const WHITELIST_KEYS = [
  "year",
  "monthsActive",
  "transactionCount",
  "savingsRatePct",
  "goalsCompletedCount",
  "winsCelebrated",
  "paidDownDebt",
  "netWorthGrew",
  "methodLabel",
  "superlatives",
].sort();

type Call = { sql: string; bindings: unknown[] };
let calls: Call[] = [];
let firstResult: unknown = null;
let runMeta: { changes: number } = { changes: 1 };

beforeEach(() => {
  jest.clearAllMocks();
  calls = [];
  firstResult = null;
  runMeta = { changes: 1 };
  mockResolveMethod.mockResolvedValue("envelope");
  mockCompute.mockResolvedValue(FULL_WRAPPED);

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    calls.push(lastCall);
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    return stmt;
  });
  stmt.first.mockImplementation(async () => firstResult);
  stmt.run.mockImplementation(async () => ({ success: true, meta: runMeta }));
});

// ── Whitelist enforcement ────────────────────────────────────────────────────

describe("buildWrappedShareSnapshot", () => {
  it("keeps ONLY whitelisted fields from a full AnnualWrapped payload", () => {
    const snap = buildWrappedShareSnapshot(FULL_WRAPPED, "Envelope");
    expect(Object.keys(snap).sort()).toEqual(WHITELIST_KEYS);
  });

  it("never leaks dollar amounts, category names, or raw sensitive fields", () => {
    const snap = buildWrappedShareSnapshot(FULL_WRAPPED, "Envelope");
    const json = JSON.stringify(snap);
    expect(json).not.toMatch(/Cents/);
    expect(json).not.toContain("topCategory");
    expect(json).not.toContain("Therapy");
    expect(json).not.toContain("4200000");
    expect(json).not.toContain("6000000");
    expect(json).not.toContain("600000");
    expect(json).not.toContain("250000");
  });

  it("reduces amounts to directions only", () => {
    const snap = buildWrappedShareSnapshot(FULL_WRAPPED, null);
    expect(snap.paidDownDebt).toBe(true);
    expect(snap.netWorthGrew).toBe(true);

    const flat = buildWrappedShareSnapshot(
      { ...FULL_WRAPPED, debtPaidCents: 0, netWorthDeltaCents: -50, netWorthStartCents: 100, netWorthEndCents: 50 },
      null,
    );
    expect(flat.paidDownDebt).toBe(false);
    expect(flat.netWorthGrew).toBe(false);

    const untracked = buildWrappedShareSnapshot(
      { ...FULL_WRAPPED, netWorthDeltaCents: null, netWorthStartCents: null, netWorthEndCents: null },
      null,
    );
    expect(untracked.netWorthGrew).toBeNull();
  });

  it("round-trips through the whitelist schema", () => {
    const snap = buildWrappedShareSnapshot(FULL_WRAPPED, "50/30/20");
    expect(wrappedShareSnapshotSchema.parse(snap)).toEqual(snap);
  });
});

describe("deriveWrappedSuperlatives", () => {
  it("derives from whitelisted numbers only and caps at 3", () => {
    const s = deriveWrappedSuperlatives({
      monthsActive: 12,
      savingsRatePct: 30,
      goalsCompletedCount: 4,
      paidDownDebt: true,
      netWorthGrew: true,
      winsCelebrated: 20,
    });
    expect(s.length).toBeLessThanOrEqual(3);
    expect(s).toContain("Showed up all 12 months");
  });

  it("returns nothing to brag about gracefully", () => {
    const s = deriveWrappedSuperlatives({
      monthsActive: 3,
      savingsRatePct: null,
      goalsCompletedCount: 0,
      paidDownDebt: false,
      netWorthGrew: null,
      winsCelebrated: 0,
    });
    expect(s).toEqual([]);
  });
});

// ── Token ────────────────────────────────────────────────────────────────────

describe("generateWrappedShareToken", () => {
  it("is 64 lowercase hex chars (≥ 32 required)", () => {
    const token = generateWrappedShareToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token.length).toBeGreaterThanOrEqual(32);
  });

  it("is unique per call", () => {
    const seen = new Set(Array.from({ length: 20 }, () => generateWrappedShareToken()));
    expect(seen.size).toBe(20);
  });
});

// ── Create ───────────────────────────────────────────────────────────────────

describe("createWrappedShare", () => {
  it("is idempotent while a share is active (existing row returned, nothing recomputed)", async () => {
    firstResult = { id: "e".repeat(64), created_at: "2026-12-27T00:00:00Z" };
    const res = await createWrappedShare(env, USER, 2026);
    expect(res.status).toBe("existing");
    if (res.status !== "not_ready") {
      expect(res.share.token).toBe("e".repeat(64));
      expect(res.share.url).toContain(`/wrapped/share/${"e".repeat(64)}`);
    }
    expect(mockCompute).not.toHaveBeenCalled();
    expect(calls.some((c) => c.sql.includes("INSERT"))).toBe(false);
    expect(mockTrack).not.toHaveBeenCalled();
  });

  it("refuses to share a thin year (not_ready, nothing inserted)", async () => {
    mockCompute.mockResolvedValue({ ...FULL_WRAPPED, monthsActive: 2 });
    const res = await createWrappedShare(env, USER, 2026);
    expect(res).toEqual({ status: "not_ready" });
    expect(calls.some((c) => c.sql.includes("INSERT"))).toBe(false);
  });

  it("inserts a fresh token + schema-valid frozen snapshot and fires audit/track", async () => {
    const res = await createWrappedShare(env, USER, 2026);
    expect(res.status).toBe("created");

    const insert = calls.find((c) => c.sql.includes("INSERT INTO wrapped_shares"));
    expect(insert).toBeDefined();
    const [token, userId, year, snapshotJson] = insert!.bindings as [string, string, number, string];
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(userId).toBe(USER);
    expect(year).toBe(2026);

    // The STORED snapshot is whitelist-only and schema-valid.
    const stored = JSON.parse(snapshotJson);
    expect(Object.keys(stored).sort()).toEqual(WHITELIST_KEYS);
    expect(wrappedShareSnapshotSchema.parse(stored)).toEqual(stored);
    expect(snapshotJson).not.toMatch(/Cents|Therapy|topCategory/);
    // Method label resolved via resolveClientBudgetMethod → the neutral
    // display name from BUDGET_METHOD_INFO (envelope → "Envelopes").
    expect(stored.methodLabel).toBe("Envelopes");

    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "wrapped_share.created", userId: USER }),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      env,
      "wrapped_share_created",
      expect.objectContaining({ userId: USER }),
    );
  });
});

// ── Revoke ───────────────────────────────────────────────────────────────────

describe("revokeWrappedShare", () => {
  it("stamps revoked_at scoped to (user_id, year) and returns true", async () => {
    const revoked = await revokeWrappedShare(env, USER, 2026);
    expect(revoked).toBe(true);
    const upd = calls.find((c) => c.sql.includes("UPDATE wrapped_shares"));
    expect(upd).toBeDefined();
    expect(upd!.sql).toContain("revoked_at IS NULL");
    expect(upd!.bindings[1]).toBe(USER);
    expect(upd!.bindings[2]).toBe(2026);
    expect(mockTrack).toHaveBeenCalledWith(env, "wrapped_share_revoked", expect.anything());
  });

  it("is idempotent — false (and no analytics) when nothing was active", async () => {
    runMeta = { changes: 0 };
    const revoked = await revokeWrappedShare(env, USER, 2026);
    expect(revoked).toBe(false);
    expect(mockTrack).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

// ── Public read ──────────────────────────────────────────────────────────────

describe("loadPublicWrappedSnapshot", () => {
  const TOKEN = "a".repeat(64);
  const VALID_SNAPSHOT = buildWrappedShareSnapshot(FULL_WRAPPED, "Envelope");

  it("rejects malformed tokens without touching the database", async () => {
    expect(await loadPublicWrappedSnapshot(env, "short")).toBeNull();
    expect(await loadPublicWrappedSnapshot(env, "Z".repeat(64))).toBeNull();
    expect(await loadPublicWrappedSnapshot(env, "../etc/passwd")).toBeNull();
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("returns null for an unknown token", async () => {
    firstResult = null;
    expect(await loadPublicWrappedSnapshot(env, TOKEN)).toBeNull();
  });

  it("returns null for a revoked token", async () => {
    firstResult = { snapshot: JSON.stringify(VALID_SNAPSHOT), revoked_at: "2026-12-30T00:00:00Z" };
    expect(await loadPublicWrappedSnapshot(env, TOKEN)).toBeNull();
  });

  it("returns the frozen snapshot for an active token", async () => {
    firstResult = { snapshot: JSON.stringify(VALID_SNAPSHOT), revoked_at: null };
    expect(await loadPublicWrappedSnapshot(env, TOKEN)).toEqual(VALID_SNAPSHOT);
  });

  it("STRIPS unknown keys smuggled into a stored snapshot (defense in depth)", async () => {
    firstResult = {
      snapshot: JSON.stringify({
        ...VALID_SNAPSHOT,
        totalSpentCents: 4_200_000,
        topCategory:     { name: "Therapy", cents: 340_000 },
        fullName:        "Jane Doe",
      }),
      revoked_at: null,
    };
    const snap = await loadPublicWrappedSnapshot(env, TOKEN);
    expect(snap).not.toBeNull();
    expect(Object.keys(snap!).sort()).toEqual(WHITELIST_KEYS);
    expect(JSON.stringify(snap)).not.toMatch(/Therapy|Jane|Cents/);
  });

  it("treats a malformed stored snapshot as missing", async () => {
    firstResult = { snapshot: "not json{", revoked_at: null };
    expect(await loadPublicWrappedSnapshot(env, TOKEN)).toBeNull();
  });
});

// ── Active-share lookup ──────────────────────────────────────────────────────

describe("getActiveWrappedShare", () => {
  it("returns null when no active share exists", async () => {
    firstResult = null;
    expect(await getActiveWrappedShare(env, USER, 2026)).toBeNull();
  });

  it("scopes the lookup to (user_id, year) and non-revoked", async () => {
    firstResult = { id: "b".repeat(64), created_at: "2026-12-27T00:00:00Z" };
    const share = await getActiveWrappedShare(env, USER, 2026);
    expect(share?.token).toBe("b".repeat(64));
    const sel = calls.find((c) => c.sql.includes("FROM wrapped_shares"));
    expect(sel!.sql).toContain("revoked_at IS NULL");
    expect(sel!.bindings).toEqual([USER, 2026]);
  });
});

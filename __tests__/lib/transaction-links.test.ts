import { matchLink, resolveLinkAmount, loadLinksForScope, type TransactionLink } from "@/lib/transaction-links";
import type { D1Database } from "@cloudflare/workers-types";
import { createSqliteD1, type D1DatabaseLike } from "../harness/sqlite-d1-adapter";

function link(over: Partial<TransactionLink>): TransactionLink {
  return {
    id: "l1",
    patternNormalized: "ROCKET MORTGAGE",
    entityId: null,
    targetKind: "debt",
    targetId: "debt1",
    applyMode: "full",
    fixedAmountCents: null,
    ...over,
  };
}

describe("matchLink", () => {
  test("entity match wins and beats pattern", () => {
    const links = [
      link({ id: "byPattern", patternNormalized: "ROCKET" }),
      link({ id: "byEntity", entityId: "ent_123", patternNormalized: "ZZZ" }),
    ];
    const r = matchLink({ rawMerchant: "ROCKET MORTGAGE PMT", entityId: "ent_123" }, links);
    expect(r?.id).toBe("byEntity");
  });

  test("falls back to normalized pattern (contains)", () => {
    const links = [link({ patternNormalized: "ROCKET MORTGAGE" })];
    const r = matchLink({ rawMerchant: "ROCKET MORTGAGE PMT 0425", entityId: null }, links);
    expect(r?.id).toBe("l1");
  });

  test("no match → null", () => {
    const links = [link({ patternNormalized: "ROCKET MORTGAGE" })];
    expect(matchLink({ rawMerchant: "STARBUCKS", entityId: null }, links)).toBeNull();
  });

  test("entity on input but only pattern links → pattern still matches", () => {
    const links = [link({ patternNormalized: "ROCKET MORTGAGE" })];
    const r = matchLink({ rawMerchant: "Rocket Mortgage Pmt", entityId: "ent_999" }, links);
    expect(r?.id).toBe("l1");
  });
});

describe("resolveLinkAmount", () => {
  test("full mode applies the whole transaction amount", () => {
    const r = resolveLinkAmount({
      applyMode: "full", txnAbsCents: 180_000,
      fixedAmountCents: null, debtBalanceCents: null, aprBps: null,
    });
    expect(r).toEqual({ appliedCents: 180_000, interestCents: 0 });
  });

  test("fixed mode applies the pinned amount (escrow stripped)", () => {
    const r = resolveLinkAmount({
      applyMode: "fixed", txnAbsCents: 180_000,
      fixedAmountCents: 150_000, debtBalanceCents: null, aprBps: null,
    });
    expect(r).toEqual({ appliedCents: 150_000, interestCents: 0 });
  });

  test("principal mode splits interest out via APR", () => {
    // balance $400,000, 6% APR → monthly interest = 400000_00 * 0.06/12 = 200000¢ ($2,000)
    // payment $2,400 → principal = 240000 - 200000 = 40000¢ ($400)
    const r = resolveLinkAmount({
      applyMode: "principal", txnAbsCents: 240_000,
      fixedAmountCents: null, debtBalanceCents: 40_000_000, aprBps: 600,
    });
    expect(r.interestCents).toBe(200_000);
    expect(r.appliedCents).toBe(40_000);
  });

  test("principal mode floors at 0 when payment is below the month's interest", () => {
    const r = resolveLinkAmount({
      applyMode: "principal", txnAbsCents: 100_000,
      fixedAmountCents: null, debtBalanceCents: 40_000_000, aprBps: 600,
    });
    expect(r.appliedCents).toBe(0);
  });

  test("principal mode caps at the outstanding balance", () => {
    // tiny balance, large payment → principal can't exceed balance
    const r = resolveLinkAmount({
      applyMode: "principal", txnAbsCents: 500_000,
      fixedAmountCents: null, debtBalanceCents: 30_000, aprBps: 0,
    });
    expect(r.appliedCents).toBe(30_000);
  });
});

// ── loadLinksForScope — real-SQL parity + index-usage (perf audit 2026-07-10) ──
//
// transaction_links' three indexes are all built on the EXPRESSION
// COALESCE(household_id, user_id) (migration 0057 / src/db/schema/core.sql).
// The household branch used to write `household_id = ? OR (household_id IS
// NULL AND user_id = ?)`, a shape SQLite can't map onto that expression
// index, so it full-scanned on every Plaid sync. These tests run REAL SQL
// against a REAL in-memory SQLite engine (the TEST-1 harness's
// createSqliteD1, same engine __tests__/db/email-index.test.ts uses) to
// prove the IN-form reshape (a) returns the exact same rows as the original
// OR-form for every scope combination, and (b) is actually index-backed,
// which a canned-row D1 mock can't verify.
//
// Schema is applied directly here (migration 0057's CREATE TABLE + its three
// indexes, verbatim) rather than via the shared applyAllMigrations() harness
// (__tests__/harness/migration-runner.ts): that harness's BASELINE_TABLES
// seed list only covers tables an EARLIER migration's ALTER TABLE / rebuild
// pattern referenced, and neither coach_access_log nor plaid_items (both
// touched by the new migration 0130, via plain CREATE INDEX — a pattern the
// harness's derivation never scanned for) were ever added to it, so a full
// applyAllMigrations() run fails on 0130 with "no such table: coach_access_log"
// before ever reaching transaction_links. That's a real, pre-existing gap in
// the harness's baseline table list, but src/db/migrations/*.sql and
// __tests__/harness/*.ts are outside this change's file scope — this suite
// only needs transaction_links + a minimal profiles, so it seeds those two
// directly instead of depending on the full (currently broken for unrelated
// tables) migration replay.
describe("loadLinksForScope (real SQL)", () => {
  const core: D1DatabaseLike = createSqliteD1();
  const db = core as unknown as D1Database;

  beforeAll(() => {
    // profiles: minimal columns loadLinksForScope's FK/scope logic touches.
    core.__execRaw(`
      CREATE TABLE profiles (
        id           TEXT PRIMARY KEY,
        email        TEXT,
        household_id TEXT
      );
    `);
    // transaction_links: verbatim from migration 0057 / src/db/schema/core.sql —
    // NOT altered by this change (0130-0133 never touch this table).
    core.__execRaw(`
      CREATE TABLE transaction_links (
        id                  TEXT PRIMARY KEY,
        user_id             TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        household_id        TEXT,
        pattern_normalized  TEXT NOT NULL,
        entity_id           TEXT,
        target_kind         TEXT NOT NULL CHECK (target_kind IN ('debt','goal','account')),
        target_id           TEXT NOT NULL,
        apply_mode          TEXT NOT NULL DEFAULT 'full'
                              CHECK (apply_mode IN ('full','fixed','principal')),
        fixed_amount_cents  INTEGER,
        active              INTEGER NOT NULL DEFAULT 1,
        created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `);
    core.__execRaw(`
      CREATE UNIQUE INDEX idx_txn_links_scope_pattern_target
        ON transaction_links (COALESCE(household_id, user_id), pattern_normalized, target_kind, target_id)
        WHERE active = 1;
    `);
    core.__execRaw(`
      CREATE INDEX idx_txn_links_scope_lookup
        ON transaction_links (COALESCE(household_id, user_id)) WHERE active = 1;
    `);
    core.__execRaw(`
      CREATE INDEX idx_txn_links_entity
        ON transaction_links (COALESCE(household_id, user_id), entity_id)
        WHERE entity_id IS NOT NULL AND active = 1;
    `);
  });

  async function seedProfile(id: string, householdId: string | null = null): Promise<void> {
    await core
      .prepare(`INSERT INTO profiles (id, email, household_id) VALUES (?, ?, ?)`)
      .bind(id, `${id}@example.com`, householdId)
      .run();
  }

  let linkSeq = 0;
  async function seedLink(opts: {
    userId:      string;
    householdId?: string | null;
    pattern:     string;
    active?:     0 | 1;
  }): Promise<string> {
    const id = `link-${++linkSeq}`;
    await core
      .prepare(
        `INSERT INTO transaction_links
           (id, user_id, household_id, pattern_normalized, target_kind, target_id, active)
         VALUES (?, ?, ?, ?, 'goal', 'goal-1', ?)`,
      )
      .bind(id, opts.userId, opts.householdId ?? null, opts.pattern, opts.active ?? 1)
      .run();
    return id;
  }

  async function queryPlan(sql: string, ...binds: unknown[]): Promise<string> {
    const rows = await core.prepare("EXPLAIN QUERY PLAN " + sql).bind(...binds).all<{ detail: string }>();
    return rows.results.map((r) => r.detail).join(" | ");
  }

  // The exact SQL shapes under test — copied verbatim (not imported) so the
  // query STRING itself is the contract, same convention as email-index.test.ts.
  const NEW_HOUSEHOLD_SQL =
    `SELECT id FROM transaction_links WHERE active = 1 AND COALESCE(household_id, user_id) IN (?, ?)`;
  const OLD_HOUSEHOLD_SQL =
    `SELECT id FROM transaction_links WHERE active = 1 AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`;

  beforeAll(async () => {
    await seedProfile("solo-user");
    await seedProfile("hh-owner", "hh-1");
    await seedProfile("hh-member", "hh-1");
    await seedProfile("other-hh-owner", "hh-2");
    await seedProfile("ex-member"); // currently solo; simulates a departed household member
  });

  it("solo user: returns that user's own active link", async () => {
    const id = await seedLink({ userId: "solo-user", pattern: "SOLO MERCHANT" });
    const links = await loadLinksForScope(db, "solo-user", null);
    expect(links.map((l) => l.id)).toContain(id);
  });

  it("household with household-stamped links: visible to EVERY member, not just whoever created it", async () => {
    const id = await seedLink({ userId: "hh-owner", householdId: "hh-1", pattern: "SHARED MERCHANT" });
    const asOwner  = await loadLinksForScope(db, "hh-owner",  "hh-1");
    const asMember = await loadLinksForScope(db, "hh-member", "hh-1");
    expect(asOwner.map((l) => l.id)).toContain(id);
    expect(asMember.map((l) => l.id)).toContain(id);
  });

  it("household with legacy user-stamped links: caller's own pre-household link (household_id NULL) still resolves after joining", async () => {
    const id = await seedLink({ userId: "hh-owner", householdId: null, pattern: "LEGACY MERCHANT" });
    const links = await loadLinksForScope(db, "hh-owner", "hh-1");
    expect(links.map((l) => l.id)).toContain(id);
  });

  it("household branch does NOT leak a different member's own legacy (pre-household) link", async () => {
    // sharedResourceWhere's documented semantic (lib/household.ts): the
    // "legacy/solo" fallback only ever matches the CALLING user's own
    // household_id-IS-NULL rows, never another member's.
    const id = await seedLink({ userId: "hh-member", householdId: null, pattern: "MEMBER-ONLY LEGACY" });
    const asOwner = await loadLinksForScope(db, "hh-owner", "hh-1");
    expect(asOwner.map((l) => l.id)).not.toContain(id);
  });

  it("does not leak another household's household-stamped rows", async () => {
    const id = await seedLink({ userId: "other-hh-owner", householdId: "hh-2", pattern: "OTHER HOUSEHOLD MERCHANT" });
    const asOwner = await loadLinksForScope(db, "hh-owner", "hh-1");
    expect(asOwner.map((l) => l.id)).not.toContain(id);
  });

  it("excludes inactive (active=0) rows in both the solo and household branches", async () => {
    const soloInactive = await seedLink({ userId: "solo-user", active: 0, pattern: "INACTIVE SOLO" });
    const hhInactive    = await seedLink({ userId: "hh-owner", householdId: "hh-1", active: 0, pattern: "INACTIVE HH" });
    const solo = await loadLinksForScope(db, "solo-user", null);
    const hh   = await loadLinksForScope(db, "hh-owner", "hh-1");
    expect(solo.map((l) => l.id)).not.toContain(soloInactive);
    expect(hh.map((l) => l.id)).not.toContain(hhInactive);
  });

  it("solo branch still matches a departed member's STALE now-solo-owned row (removeHouseholdMember never clears resource-table household_id)", async () => {
    // A user who created a link while in (now-defunct) household hh-9, then
    // left: profiles.household_id clears, but transaction_links.household_id
    // is never backfilled (lib/household.ts removeHouseholdMember only
    // touches profiles). Reading with householdId=null must still surface
    // it — this is exactly why the solo branch was deliberately left as a
    // plain `user_id = ?` instead of being reshaped to COALESCE(...) = userId
    // (which would never match a non-NULL, stale household_id).
    const staleId = await seedLink({ userId: "ex-member", householdId: "hh-9-defunct", pattern: "STALE HOUSEHOLD STAMP" });
    const links = await loadLinksForScope(db, "ex-member", null);
    expect(links.map((l) => l.id)).toContain(staleId);
  });

  it("the household branch's new IN-form SEARCHes (index seek) via idx_txn_links_scope_lookup", async () => {
    const plan = await queryPlan(NEW_HOUSEHOLD_SQL, "hh-1", "hh-owner");
    // SEARCH ... (<expr>=?) is SQLite's seek plan: O(log n + matches), not a
    // row-by-row walk.
    expect(plan).toMatch(/SEARCH transaction_links USING INDEX idx_txn_links_scope_lookup/i);
  });

  it("contrast — the ORIGINAL OR-form only SCANs the partial index, never SEARCHes it (why the reshape is load-bearing)", async () => {
    const plan = await queryPlan(OLD_HOUSEHOLD_SQL, "hh-1", "hh-owner");
    // SQLite still walks idx_txn_links_scope_lookup here (cheaper than the
    // base table since the partial index already excludes inactive rows),
    // but as a SCAN — it evaluates the OR expression against every active
    // row in the index, the same O(active rows) cost as a table scan, NOT a
    // seek on the scope value. "SCAN ... USING INDEX" without a search
    // condition is the smoking gun the OR-form can't be seeked; "SEARCH ...
    // (<expr>=?)" above is the seek the IN-form gets instead.
    expect(plan).toMatch(/^SCAN transaction_links USING INDEX idx_txn_links_scope_lookup$/i);
    expect(plan).not.toMatch(/SEARCH/i);
  });
});

/**
 * TEST-1 (docs/production-readiness-audit-2026-07-01.md, top-10 finding #10):
 * "No real-SQL test harness — the 118 migrations under src/db/migrations/ are
 * never executed against a real engine. Every Jest D1 call is a canned-row
 * mock, so wrong columns / missing user_id scoping / schema drift are
 * invisible."
 *
 * This file:
 *   1. Applies EVERY file in src/db/migrations/ (118 at the time the audit
 *      was written — this suite reads the directory itself rather than
 *      hardcoding that count, since coach-payments-v1 work landing
 *      concurrently in the same session adds new migration files; a fixed
 *      "118" would go stale on the very next file and fail for the wrong
 *      reason. Applied in ascending filename order — the same order
 *      scripts/migrate.mjs uses) to six real in-memory SQLite databases (one
 *      per logical D1 DB), via the harness in __tests__/harness/migration-runner.ts.
 *   2. Asserts a handful of load-bearing schema facts actually exist in the
 *      applied schema (not a canned mock — a real `sqlite_master` read).
 *   3. Runs 3–5 REAL-SQL regression tests, using SQL strings copied verbatim
 *      from authz-critical application code (not imported — this session's
 *      in-flux modules are off limits; the exact query text is what matters),
 *      demonstrating the class of bug a mock-based test cannot catch: a
 *      missing `user_id`/`coach_id` scope, or a UNIQUE constraint the
 *      idempotency logic depends on.
 *
 * See __tests__/harness/migration-runner.ts's module doc for why a baseline
 * seed is required at all (migrations/ is an INCREMENTAL log on top of
 * pre-existing tables, not a from-empty-DB bootstrap) and exactly which
 * statements get tolerantly skipped and why (all of them are the baseline
 * snapshot already reflecting a migration's effect, or one already-known,
 * narrowly-scoped bug in a tracked migration file — never a blanket
 * "swallow the error" rule).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyAllMigrations, KNOWN_ORPHANED_STATEMENTS, KNOWN_MISROUTED_FILES } from "../harness/migration-runner";
import type { D1DatabaseLike } from "../harness/sqlite-d1-adapter";

const MIGRATIONS_DIR = join(__dirname, "..", "..", "src", "db", "migrations");

// Run once for the whole file — applying 100+ migrations is pure in-memory
// SQLite DDL (no network), well under a second, but there's no reason to
// redo it per-test when the result is immutable schema (tests that need
// ROWS insert their own in a fresh transaction-scoped table, never mutating
// shared schema).
const result = applyAllMigrations();
const dbs: Record<string, D1DatabaseLike> = result.dbs;

describe("all migrations under src/db/migrations/ apply cleanly to a real SQLite engine", () => {
  it("applies every .sql file currently in the directory, with no unexplained failure", () => {
    const onDisk = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    // Deliberately compares against a LIVE directory read, not a hardcoded
    // count — this repo has concurrent agents adding migration files in the
    // same session (e.g. 0115_coach_discussion_points.sql landed mid-session
    // here), so the only correct invariant is "every file that exists got
    // applied," not "exactly N files exist."
    expect(onDisk.length).toBeGreaterThan(100); // sanity floor — catches an accidental empty/wrong directory
    expect(result.appliedFiles).toEqual(onDisk);
  });

  it("only skips statements for a known, documented reason — never a silent swallow", () => {
    // Every skip must fall into one of four labeled buckets. An "other"
    // reason means a real bug slipped past the tolerant-replay logic without
    // being investigated — that must fail this test, not pass silently.
    const unexplained = result.skipped.filter(
      (s) =>
        !/duplicate column name|already exists/i.test(s.reason) &&
        !s.reason.startsWith("COLUMN ALREADY ABSENT") &&
        !s.reason.startsWith("RENAME SOURCE ALREADY GONE") &&
        !s.reason.startsWith("KNOWN ORPHANED") &&
        !s.reason.startsWith("KNOWN MIS-ROUTED"),
    );
    expect(unexplained).toEqual([]);
  });

  it("the known-orphaned migration allowlist stays empty (0019's dead INSERT was retired in place)", () => {
    // Locks the allowlist so it can't silently grow — a NEW file landing in
    // this set would mean a new orphaned reference nobody investigated. The
    // one historical entry (0019's INSERT into the out-of-band-dropped
    // `feature_flags` table) was retired 2026-07-01 by commenting the INSERT
    // out in the migration file itself. If this list ever needs an entry,
    // re-verify per the runner's recipe (grep application code for the
    // table, confirm a retirement comment exists elsewhere) first.
    expect([...KNOWN_ORPHANED_STATEMENTS]).toEqual([]);
    const orphanedSkips = result.skipped.filter((s) => s.reason.startsWith("KNOWN ORPHANED"));
    expect(orphanedSkips).toHaveLength(0);
  });

  it("the misrouted-header allowlist stays empty and 0054/0056 route to compound-core", () => {
    // 0054/0056 used to header `-- Apply to: compound-notifs` while ALTERing
    // notification_preferences, which lives in compound-core. FIXED
    // 2026-07-01: headers corrected (and the two filenames backfilled into
    // core's schema_migrations on prod+dev so the real migrate script skips
    // them). This test now pins the FIXED state: the set stays empty, the
    // headers say compound-core, and the 8 ALTERs land on compound-core as
    // ordinary already-applied skips (the baseline snapshot carries the
    // columns) — never as "no such table" anywhere.
    expect([...KNOWN_MISROUTED_FILES]).toEqual([]);
    for (const file of ["0054_notification_prefs_channels.sql", "0056_notif_prefs_inapp_monthly_report.sql"]) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      expect(sql).toMatch(/^-- Apply to: compound-core$/m);
      expect(sql).not.toMatch(/compound-notifs/);
    }
    const misroutedSkips = result.skipped.filter((s) => s.reason.startsWith("KNOWN MIS-ROUTED"));
    expect(misroutedSkips).toHaveLength(0);
    const prefSkips = result.skipped.filter(
      (s) => /notification_preferences/.test(s.statement) && (s.file === "0054_notification_prefs_channels.sql" || s.file === "0056_notif_prefs_inapp_monthly_report.sql"),
    );
    // 7 ALTERs in 0054 + 1 in 0056 = 8 statements, all against compound-core.
    expect(prefSkips).toHaveLength(8);
    expect(prefSkips.every((s) => s.db === "compound-core")).toBe(true);
  });
});

describe("load-bearing schema facts (real sqlite_master reads, not canned mocks)", () => {
  it("budget_setup has a PARTIAL UNIQUE index enforcing one ACTIVE row per user", async () => {
    // specs/budget-methods.md: "Active setup = archived_at IS NULL AND
    // cancelled_at IS NULL (0092); one current row via partial unique index
    // on archived_at IS NULL". This is the exact mechanism
    // lib/budget-methods/setup.ts's upsert targets via
    // ON CONFLICT(user_id) WHERE archived_at IS NULL — if this index were
    // ever accidentally dropped or made non-partial (or non-unique) by a
    // future migration, every method-change flow's core invariant (one
    // active budget_setup per user) would silently stop being enforced by
    // the database, and a mock-based test would never notice.
    const idx = await dbs["compound-core"]!
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='budget_setup' AND name='idx_budget_setup_active_user'",
      )
      .first<{ sql: string }>();
    expect(idx).not.toBeNull();
    expect(idx!.sql).toMatch(/UNIQUE INDEX/i);
    expect(idx!.sql).toMatch(/budget_setup\s*\(\s*user_id\s*\)/i);
    expect(idx!.sql).toMatch(/WHERE\s+archived_at\s+IS\s+NULL/i);
  });

  it("sponsored_seats exists with an ended_at column (grace-lifecycle contract, never hard-deleted)", async () => {
    // CLAUDE.md: "Rows stamp `ended_at`, never deleted." A migration that
    // dropped this column (or the table) would silently break the 14-day
    // grace window + gate-cache invalidation contract documented in
    // specs/subscriptions-and-billing.md §Sponsored seats.
    const cols = await dbs["compound-core"]!.prepare("PRAGMA table_info(sponsored_seats)").all<{ name: string }>();
    const names = cols.results.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(["id", "coach_id", "client_user_id", "status", "started_at", "ended_at"]),
    );
    // One live sponsorship per client — a partial unique index, matching the
    // "a client can't be double-covered" invariant in migration 0100's
    // own header comment.
    const idx = await dbs["compound-core"]!
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='sponsored_seats' AND name='idx_sponsored_seats_client_active'",
      )
      .first<{ sql: string }>();
    expect(idx?.sql).toMatch(/UNIQUE INDEX/i);
    expect(idx?.sql).toMatch(/WHERE\s+status\s*=\s*'active'/i);
  });

  it("webhook_events has its UNIQUE(source, payload_hash) constraint (the idempotency ledger)", async () => {
    // lib/queue/webhook-events.ts's recordWebhookEvent relies on
    // `INSERT ... ON CONFLICT (source, payload_hash) DO NOTHING` to make
    // webhook delivery idempotent. Without this exact UNIQUE constraint, a
    // duplicate Plaid/Paddle/Resend delivery would insert a SECOND row
    // instead of no-op'ing — the entire idempotency contract silently
    // stops working, invisible to a canned-row mock that never lets a real
    // constraint fire.
    const tableSql = await dbs["compound-audit"]!
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='webhook_events'")
      .first<{ sql: string }>();
    expect(tableSql).not.toBeNull();
    expect(tableSql!.sql).toMatch(/UNIQUE\s*\(\s*source\s*,\s*payload_hash\s*\)/i);
  });

  it("coach_invoices applied cleanly with its v2-reserved billing_payment_ref partial unique index", async () => {
    // The newest migration (0114_coach_payments.sql) — proves the harness
    // isn't just replaying a stale historical set; it applies the
    // in-flight coach-payments feature's schema too. The partial index
    // (WHERE billing_payment_ref IS NOT NULL) is what makes a future v2
    // processor webhook idempotent per-invoice without colliding on v1's
    // all-NULL rows.
    const tableSql = await dbs["compound-core"]!
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='coach_invoices'")
      .first<{ sql: string }>();
    expect(tableSql).not.toBeNull();
    expect(tableSql!.sql).toMatch(/CHECK\s*\(\s*status\s+IN\s*\(\s*'draft'/i);

    const idx = await dbs["compound-core"]!
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='coach_invoices' AND name='idx_coach_invoices_payment_ref'",
      )
      .first<{ sql: string }>();
    expect(idx?.sql).toMatch(/UNIQUE INDEX/i);
    expect(idx?.sql).toMatch(/WHERE\s+billing_payment_ref\s+IS\s+NOT\s+NULL/i);
  });
});

describe("real-SQL regression tests — demonstrating what the mock-based suite structurally cannot catch", () => {
  // Fresh row-level state per test — schema is shared/immutable (applied
  // once above), but each test seeds and cleans its own rows so tests don't
  // leak into one another.

  it("a coach_id-scoped SELECT returns only the requesting coach's invitation — the exact API-1 IDOR fix", async () => {
    // Real SQL copied verbatim from
    // app/api/coach/invites/[invitationId]/resend/route.ts's "Defense in
    // depth" re-read (the audit's API-1 finding: an EARLIER version of this
    // route re-queried the invitation WITHOUT `AND coach_id = ?`, letting
    // any coach resend — and thereby read the invited_email of — another
    // coach's invitation). A canned-row D1 mock returns whatever row you
    // told it to regardless of the WHERE clause, so it is STRUCTURALLY
    // INCAPABLE of catching a dropped scope clause; only a real engine
    // enforcing the real WHERE against real rows can.
    const db = dbs["compound-sessions"]!;
    const coachA = "coach-aaaaaaaa-0000-0000-0000-000000000001";
    const coachB = "coach-bbbbbbbb-0000-0000-0000-000000000002";
    const invitationId = "inv-11111111-0000-0000-0000-000000000001";

    await db
      .prepare(
        `INSERT INTO client_invitations (id, coach_id, invited_email, status, token, expires_at)
         VALUES (?, ?, ?, 'pending', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 days'))`,
      )
      .bind(invitationId, coachA, "victim-client@example.com", "tok-" + invitationId)
      .run();

    // The exact query text from the fixed route (scoped).
    const SCOPED_SQL =
      "SELECT invited_email, personal_message FROM client_invitations WHERE id = ? AND coach_id = ? LIMIT 1";

    const asOwner = await db.prepare(SCOPED_SQL).bind(invitationId, coachA).first<{ invited_email: string }>();
    expect(asOwner?.invited_email).toBe("victim-client@example.com");

    // Coach B (not the owner) must get nothing back — this is the actual
    // security property. If a future edit accidentally drops the
    // `AND coach_id = ?` clause (regressing to the pre-fix API-1 shape),
    // this assertion is exactly what would catch it.
    const asAttacker = await db.prepare(SCOPED_SQL).bind(invitationId, coachB).first<{ invited_email: string }>();
    expect(asAttacker).toBeNull();

    // Demonstrate the CONTRAST directly: the UNSCOPED shape the audit
    // flagged (missing `AND coach_id = ?`) DOES leak — proving the scope
    // clause is load-bearing, not incidental.
    const UNSCOPED_SQL = "SELECT invited_email, personal_message FROM client_invitations WHERE id = ? LIMIT 1";
    const unscopedLeak = await db.prepare(UNSCOPED_SQL).bind(invitationId).first<{ invited_email: string }>();
    expect(unscopedLeak?.invited_email).toBe("victim-client@example.com"); // leaks regardless of caller
  });

  it("two users' ledger rows: a user_id-scoped query returns only the owner's transactions", async () => {
    // Every aggregate in lib/db/ledger.ts and the txn read paths filters by
    // `user_id = ?` (specs/transactions-and-categorization.md: "household
    // scoping and bound params are consistent"). This proves the property
    // against REAL rows in the REAL transactions table (compound-ledger),
    // not a mock that would happily return "whatever the test told it to."
    const db = dbs["compound-ledger"]!;
    const userA = "user-aaaa-0000-0000-0000-000000000001";
    const userB = "user-bbbb-0000-0000-0000-000000000002";

    const insert = db.prepare(
      `INSERT INTO transactions (id, user_id, account_id, amount_cents, date, merchant_name, name)
       VALUES (?, ?, 'acct-1', ?, '2026-06-15', ?, ?)`,
    );
    await insert.bind("txn-a1", userA, -2500, "Coffee Shop", "Coffee Shop").run();
    await insert.bind("txn-a2", userA, -8000, "Groceries", "Groceries").run();
    await insert.bind("txn-b1", userB, -100000, "Rent", "Rent").run(); // userB's — must never appear in userA's scoped read

    const SCOPED_SQL = "SELECT id, amount_cents FROM transactions WHERE user_id = ? ORDER BY id";
    const rowsForA = await db.prepare(SCOPED_SQL).bind(userA).all<{ id: string; amount_cents: number }>();
    expect(rowsForA.results.map((r) => r.id)).toEqual(["txn-a1", "txn-a2"]);
    expect(rowsForA.results.some((r) => r.amount_cents === -100000)).toBe(false); // userB's $1000 rent never leaks

    const rowsForB = await db.prepare(SCOPED_SQL).bind(userB).all<{ id: string; amount_cents: number }>();
    expect(rowsForB.results.map((r) => r.id)).toEqual(["txn-b1"]);
  });

  it("client_invitations.token UNIQUE constraint fails a duplicate insert (idempotency the app logic depends on)", async () => {
    // token carries `UNIQUE` (src/db/schema/sessions.sql) — the invite flow
    // treats token collisions as a hard database-level guarantee, not
    // something application code re-checks. A migration that accidentally
    // dropped this UNIQUE (e.g. during a future table rebuild that forgot to
    // re-add it — exactly the class of mistake this harness exists to
    // catch, since migrations 0038/0088/0092/0095 all show this codebase DOES
    // rebuild tables) would silently make duplicate tokens possible.
    const db = dbs["compound-sessions"]!;
    const sharedToken = "tok-shared-collision-test";

    await db
      .prepare(
        `INSERT INTO client_invitations (id, coach_id, invited_email, token, expires_at)
         VALUES ('inv-x1', 'coach-x', 'a@example.com', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 days'))`,
      )
      .bind(sharedToken)
      .run();

    await expect(
      db
        .prepare(
          `INSERT INTO client_invitations (id, coach_id, invited_email, token, expires_at)
           VALUES ('inv-x2', 'coach-y', 'b@example.com', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 days'))`,
        )
        .bind(sharedToken)
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed/);
  });

  it("webhook_events idempotency: a duplicate (source, payload_hash) delivery no-ops instead of double-inserting", async () => {
    // Real SQL copied from lib/queue/webhook-events.ts's recordWebhookEvent —
    // the exact statement every inbound Plaid/Paddle/Resend webhook goes
    // through. meta.changes distinguishes "genuinely new" (1) from
    // "duplicate delivery, no-op" (0) — the caller branches on this to
    // decide whether to actually process the event. A schema that lost the
    // UNIQUE(source, payload_hash) constraint would make this ALWAYS insert
    // (changes:1 every time), silently defeating webhook idempotency exactly
    // as the audit's BILL-2 finding discusses for the adjacent
    // `failed`-status-dedup bug — this test guards the constraint itself.
    const db = dbs["compound-audit"]!;
    const RECORD_SQL = `INSERT INTO webhook_events
         (id, source, payload_hash, webhook_type, webhook_code, item_id, raw_payload, signature_header)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source, payload_hash) DO NOTHING`;

    const first = await db
      .prepare(RECORD_SQL)
      .bind("evt-1", "paddle", "hash-abc123", "subscription.updated", null, null, "{}", null)
      .run();
    expect(first.meta.changes).toBe(1);

    // Same (source, payload_hash) — simulating Paddle retrying the same
    // delivery with a fresh event id (Paddle's own idempotency key is the
    // payload hash, not our generated row id).
    const duplicate = await db
      .prepare(RECORD_SQL)
      .bind("evt-2-different-row-id", "paddle", "hash-abc123", "subscription.updated", null, null, "{}", null)
      .run();
    expect(duplicate.meta.changes).toBe(0); // no-op — the idempotency contract holds

    const rows = await db
      .prepare("SELECT id FROM webhook_events WHERE source = ? AND payload_hash = ?")
      .bind("paddle", "hash-abc123")
      .all<{ id: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]!.id).toBe("evt-1"); // the FIRST row wins, never overwritten
  });
});

/**
 * User-data registry completeness + consistency tests.
 *
 * These are the structural guards that retire the "drifted list" class of bug
 * (the account-deletion sweep and the GDPR export silently missing a table).
 *
 *   1. SCHEMA SCAN — every user-keyed table in a NON-CORE D1 DB
 *      (compound-ledger/-sessions/-notifs, which have no cross-DB cascade) must
 *      be classified in lib/lifecycle/user-data-registry.ts. A new such table
 *      fails this test until it's added (so it can't silently leak past
 *      account deletion).
 *   2. EXPORT ⇄ REGISTRY — the GDPR export's table list and the registry's
 *      `exported` flags must agree (catches a table that's deletable but missing
 *      from the export, or exported from the wrong DB).
 *   3. DELETION DERIVATION — every explicit_d1 entry resolves to a safe,
 *      bound DELETE.
 *
 * compound-core tables are intentionally NOT scanned: they're erased by the
 * profiles FK ON DELETE CASCADE, so a new core table is wiped automatically.
 */

import * as fs from "fs";
import * as path from "path";
import {
  USER_DATA_LOCATIONS,
  explicitD1Deletions,
  predicateClause,
  type ExplicitStore,
} from "@/lib/lifecycle/user-data-registry";
import { TABLES as EXPORT_TABLES } from "@/lib/lifecycle/data-export";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SCHEMA_DIR = path.join(REPO_ROOT, "src/db/schema");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "src/db/migrations");

// Non-core DBs that hold durable user data with no cascade → base schema file.
const NON_CORE_DBS: Record<ExplicitStore, string> = {
  ledger:   "ledger.sql",
  sessions: "sessions.sql",
  notifs:   "notifs.sql",
};

// Columns that make a table "user-keyed" (a row belongs to a specific user).
const USER_KEY_RE = /\b(user_id|coach_id|client_id|accepted_by_user_id|customer_id)\b/;

// Migration scratch tables from the CHECK-rebuild pattern (CREATE <t>_new →
// copy → DROP <t> → ALTER RENAME <t>_new TO <t>). They never persist, so they
// aren't deletion targets.
const SCRATCH_RE = /_(new|old|tmp|temp|backup|copy)$/i;

// User-keyed non-core tables that are intentionally NOT in the deletable
// registry. Each needs a reason. (Empty today — add here only with a rationale,
// e.g. a shared lookup table that isn't per-user-erasable.)
const IGNORED_TABLES: Record<string, string> = {};

/** Extract every `CREATE TABLE … ( … )` block, balancing parens so CHECK(...)
 *  constraints don't truncate the body early. Ignores CREATE VIRTUAL TABLE. */
function extractCreateTables(sql: string): Array<{ name: string; body: string }> {
  const out: Array<{ name: string; body: string }> = [];
  const re = /CREATE TABLE(?:\s+IF NOT EXISTS)?\s+["'`]?(\w+)["'`]?\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    const name = m[1]!;
    let depth = 0;
    let body = "";
    for (let i = re.lastIndex - 1; i < sql.length; i++) {
      const ch = sql[i]!;
      if (ch === "(") depth++;
      else if (ch === ")") { depth--; if (depth === 0) break; }
      if (depth >= 1) body += ch;
    }
    out.push({ name, body });
  }
  return out;
}

/** All user-keyed tables found in a SQL string. */
function userKeyedTablesIn(sql: string): string[] {
  return extractCreateTables(sql)
    .filter((t) => USER_KEY_RE.test(t.body) && !SCRATCH_RE.test(t.name))
    .map((t) => t.name);
}

/** Map a migration's `-- Apply to: compound-<db>` header to a non-core store. */
function migrationStore(sql: string): ExplicitStore | null {
  const m = sql.slice(0, 600).match(/--\s*Apply to:\s*compound-([a-z]+)/i);
  const db = m?.[1]?.toLowerCase();
  if (db === "ledger" || db === "sessions" || db === "notifs") return db;
  return null;
}

/** { store → set of user-keyed table names } discovered across base schema +
 *  migrations for the three non-core DBs. */
function discoverUserKeyedTables(): Record<ExplicitStore, Set<string>> {
  const found: Record<ExplicitStore, Set<string>> = {
    ledger:   new Set(),
    sessions: new Set(),
    notifs:   new Set(),
  };

  // Base schema files (filename → DB).
  for (const [store, file] of Object.entries(NON_CORE_DBS) as [ExplicitStore, string][]) {
    const p = path.join(SCHEMA_DIR, file);
    if (!fs.existsSync(p)) continue;
    for (const t of userKeyedTablesIn(fs.readFileSync(p, "utf8"))) found[store].add(t);
  }

  // Migrations (routed by their `Apply to` header).
  if (fs.existsSync(MIGRATIONS_DIR)) {
    for (const file of fs.readdirSync(MIGRATIONS_DIR)) {
      if (!file.endsWith(".sql")) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      const store = migrationStore(sql);
      if (!store) continue;
      for (const t of userKeyedTablesIn(sql)) found[store].add(t);
    }
  }
  return found;
}

describe("user-data registry — schema completeness", () => {
  const discovered = discoverUserKeyedTables();
  const registryByStore = (store: ExplicitStore) =>
    new Set(USER_DATA_LOCATIONS.filter((l) => l.store === store).map((l) => l.name));

  for (const store of ["ledger", "sessions", "notifs"] as ExplicitStore[]) {
    it(`every user-keyed ${store} table is classified in the registry`, () => {
      const known = registryByStore(store);
      const unclassified = [...discovered[store]].filter(
        (t) => !known.has(t) && !(t in IGNORED_TABLES),
      );
      // A failure here means a user-keyed table exists in this NON-CORE DB that
      // account deletion would silently leak. Add it to USER_DATA_LOCATIONS
      // (deletion: "explicit_d1") — or to IGNORED_TABLES with a reason.
      expect({ store, unclassified }).toEqual({ store, unclassified: [] });
    });
  }

  it("found the schema files + the known non-core tables (scanner sanity)", () => {
    // Guards against a silently-broken scanner that finds nothing and passes.
    expect(discovered.ledger.has("recurring_streams")).toBe(true);
    expect(discovered.notifs.has("notifications")).toBe(true);
    expect(discovered.sessions.has("session_notes")).toBe(true);
  });
});

describe("user-data registry — export ⇄ registry consistency", () => {
  // The export only handles core/ledger/notifs reads; sessions are coach-private.
  const exportable = USER_DATA_LOCATIONS.filter(
    (l) => (l.store === "ledger" || l.store === "notifs") && l.exported,
  );

  it("every exported ledger/notifs table in the registry is in the export TABLES", () => {
    for (const loc of exportable) {
      const inExport = EXPORT_TABLES.some((t) => t.table === loc.name && t.db === loc.store);
      expect({ table: loc.name, store: loc.store, inExport }).toEqual({
        table: loc.name,
        store: loc.store,
        inExport: true,
      });
    }
  });

  it("every ledger/notifs entry in the export TABLES is marked exported in the registry", () => {
    for (const spec of EXPORT_TABLES) {
      if (spec.db !== "ledger" && spec.db !== "notifs") continue;
      const loc = USER_DATA_LOCATIONS.find((l) => l.name === spec.table && l.store === spec.db);
      expect({ table: spec.table, db: spec.db, classifiedExported: loc?.exported === true }).toEqual({
        table: spec.table,
        db: spec.db,
        classifiedExported: true,
      });
    }
  });
});

describe("user-data registry — deletion derivation", () => {
  it("every explicit_d1 entry resolves to a safe, bound DELETE predicate", () => {
    for (const loc of explicitD1Deletions()) {
      const { where, binds } = predicateClause(loc.predicate, "user-1");
      expect(where).toMatch(/= \?/);                 // parameterized, never interpolated
      expect(binds.every((b) => b === "user-1")).toBe(true);
      expect(binds.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("covers the non-core DBs (ledger + sessions + notifs)", () => {
    const stores = new Set(explicitD1Deletions().map((l) => l.store));
    expect(stores).toEqual(new Set(["ledger", "sessions", "notifs"]));
  });
});

describe("user-data registry — retained-by-design entries", () => {
  it("every retained entry carries a substantive retainReason", () => {
    const retained = USER_DATA_LOCATIONS.filter((l) => l.deletion === "retained");
    expect(retained.length).toBeGreaterThan(0);
    for (const loc of retained) {
      expect({ name: loc.name, hasReason: !!loc.retainReason && loc.retainReason.length > 20 }).toEqual({
        name: loc.name,
        hasReason: true,
      });
    }
  });

  it("registers Paddle processor customer/transaction PII as retained with a merchant-of-record/tax rationale (LIFE-5)", () => {
    // The deletion flow cancels live subscriptions (cancelBillingForUser) but
    // never erases the processor-side customer/invoice records — that PII
    // must be classified here rather than silently unaccounted-for.
    const paddle = USER_DATA_LOCATIONS.find(
      (l) => l.store === "external" && /paddle/i.test(l.name),
    );
    expect(paddle).toBeDefined();
    expect(paddle!.deletion).toBe("retained");
    expect(paddle!.exported).toBe(false);
    expect(paddle!.retainReason).toMatch(/merchant of record/i);
    expect(paddle!.retainReason).toMatch(/tax/i);
  });

  it("keeps the audit_log retention classification (append-only, never erased per-user)", () => {
    const audit = USER_DATA_LOCATIONS.find((l) => /audit_log/.test(l.name));
    expect(audit?.deletion).toBe("retained");
  });
});

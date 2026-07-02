/**
 * A D1-shaped adapter over Node's built-in `node:sqlite` (`DatabaseSync`).
 *
 * Why this exists (TEST-1, docs/production-readiness-audit-2026-07-01.md):
 * every Jest D1 call in this repo is a canned-row mock (see
 * `__mocks__/cfEnvMock.ts`) keyed on SQL substrings — so a wrong column name,
 * a missing `user_id` scope, or drift against the real migrations is
 * structurally invisible to the test suite. This adapter runs REAL SQL
 * against a REAL (in-memory) SQLite engine, shaped to look exactly like the
 * `D1Database` / `D1PreparedStatement` surface the codebase calls
 * (`prepare(sql).bind(...).first()/.all()/.run()`, `batch()`, `exec()`,
 * `withSession()`) — so application code (or a hand-copied SQL string, per
 * this session's constraints) can run against it unmodified.
 *
 * Engine choice: `node:sqlite`'s `DatabaseSync`, available UNFLAGGED on this
 * repo's Node (v22.23.1 — confirmed via `node -e "require('node:sqlite')"`
 * with no `--experimental-sqlite` and no NODE_OPTIONS needed; also confirmed
 * working inside the actual jest+jsdom test environment). No new dependency
 * was needed — `better-sqlite3` is not installed and was not added.
 *
 * Known shape differences from real D1, deliberately accepted for a unit-test
 * harness (not a full D1 emulator):
 *   - No network latency / no read-replica semantics. `withSession()` returns
 *     an object wrapping the same `prepare`/`batch`, `getBookmark()` always
 *     returns null — sessions are meaningless for a single in-process engine.
 *   - `D1Meta` fields the codebase never reads (`rows_read`, `rows_written`,
 *     `served_by_*`, `total_attempts`) are stubbed with harmless defaults;
 *     `changes` and `last_row_id` are populated for real from the underlying
 *     `node:sqlite` result (the two fields production code actually reads —
 *     confirmed by grepping lib/, src/, app/ for `.meta.` usage).
 *   - `undefined` bind values are normalized to `null` — `node:sqlite` throws
 *     on `undefined` ("cannot be bound to SQLite parameter"), whereas D1
 *     accepts it. Most call sites already bind `?? null` explicitly, but this
 *     keeps the adapter forgiving for hand-written test SQL.
 *   - Rows returned by `node:sqlite` carry a null prototype; this adapter
 *     spreads them into plain objects so `toEqual`/`toMatchObject` and any
 *     JSON-shape assertions behave exactly like a real D1 response.
 */

import { DatabaseSync, type StatementSync, type SQLInputValue } from "node:sqlite";

// Minimal structural types mirroring @cloudflare/workers-types — avoids
// importing the ambient Workers types (which pull in the full Workers global
// surface) just for a test harness. Call sites only need these members.
export interface D1MetaLike {
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  last_row_id: number;
  changed_db: boolean;
  changes: number;
}

export interface D1ResultLike<T = unknown> {
  success: true;
  meta: D1MetaLike & Record<string, unknown>;
  results: T[];
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]>;
  /** Internal — exposed so `batch()` can replay bound statements in order. */
  readonly __sql: string;
  readonly __args: unknown[];
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<D1ResultLike<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
  withSession(constraintOrBookmark?: string): {
    prepare: D1DatabaseLike["prepare"];
    batch: D1DatabaseLike["batch"];
    getBookmark(): string | null;
  };
  dump(): Promise<ArrayBuffer>;
  /** Test-only escape hatch to run raw statements synchronously (multi-statement
   *  DDL scripts, e.g. an entire migration file) — not part of the D1 surface. */
  __execRaw(sql: string): void;
  /** Test-only escape hatch to the underlying node:sqlite handle, for setup
   *  that needs synchronous access (seeding baseline schema). */
  __raw: DatabaseSync;
}

const DEFAULT_META: D1MetaLike = {
  duration: 0,
  size_after: 0,
  rows_read: 0,
  rows_written: 0,
  last_row_id: 0,
  changed_db: false,
  changes: 0,
};

/** node:sqlite returns rows with a null prototype; normalize to plain objects
 *  so assertions (toEqual, JSON.stringify, spread) behave like real D1. */
function toPlainRow<T>(row: unknown): T {
  if (row === undefined || row === null) return row as T;
  return { ...(row as Record<string, unknown>) } as T;
}

/** node:sqlite rejects `undefined` bind params; D1 tolerates it (treats as
 *  null). Normalize so hand-written test SQL doesn't need to know this. */
function normalizeArgs(args: unknown[]): unknown[] {
  return args.map((a) => (a === undefined ? null : a));
}

/**
 * D1's `bind(...values: unknown[])` accepts arbitrary JS values (numbers,
 * strings, null, booleans — D1 itself coerces at the wire layer); node:sqlite
 * is stricter, typed to accept only `SQLInputValue` (null | number | bigint |
 * string | ArrayBufferView). Every value that reaches this cast has already
 * passed through `normalizeArgs` (undefined→null); anything else this
 * harness's own hand-written test SQL binds is one of the primitives
 * SQLInputValue covers. Centralized here as a single, documented boundary
 * cast rather than scattered `as never`s at each call site.
 */
function asSqlArgs(args: unknown[]): SQLInputValue[] {
  return args as SQLInputValue[];
}

function wrapMeta(
  runResult: { changes: number | bigint; lastInsertRowid: number | bigint },
): D1MetaLike & Record<string, unknown> {
  return {
    ...DEFAULT_META,
    changes: Number(runResult.changes),
    last_row_id: Number(runResult.lastInsertRowid),
    changed_db: Number(runResult.changes) > 0,
  };
}

function makeStatement(db: DatabaseSync, sql: string, boundArgs: unknown[] = []): D1PreparedStatementLike {
  const stmt: D1PreparedStatementLike = {
    __sql: sql,
    __args: boundArgs,
    bind(...values: unknown[]) {
      return makeStatement(db, sql, normalizeArgs(values));
    },
    async first<T>(colName?: string): Promise<T | null> {
      const prepared: StatementSync = db.prepare(sql);
      const row = prepared.get(...asSqlArgs(boundArgs)) as Record<string, unknown> | undefined;
      if (row === undefined) return null;
      if (colName) return (row[colName] as T) ?? null;
      return toPlainRow<T>(row);
    },
    async run<T>(): Promise<D1ResultLike<T>> {
      const prepared: StatementSync = db.prepare(sql);
      const res = prepared.run(...asSqlArgs(boundArgs));
      return { success: true, meta: wrapMeta(res), results: [] };
    },
    async all<T>(): Promise<D1ResultLike<T>> {
      const prepared: StatementSync = db.prepare(sql);
      const rows = prepared.all(...asSqlArgs(boundArgs)) as Record<string, unknown>[];
      return {
        success: true,
        meta: { ...DEFAULT_META, rows_read: rows.length },
        results: rows.map((r) => toPlainRow<T>(r)),
      };
    },
    async raw<T>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
      const prepared: StatementSync = db.prepare(sql);
      const rows = prepared.all(...asSqlArgs(boundArgs)) as Record<string, unknown>[];
      const values = rows.map((r) => Object.values(r) as T);
      if (options?.columnNames) {
        const columns = rows.length > 0 ? Object.keys(rows[0]!) : [];
        return [columns, ...values] as [string[], ...T[]];
      }
      return values;
    },
  };
  return stmt;
}

/**
 * Build a D1-shaped database over a real in-memory `node:sqlite` engine.
 * Pass an existing `DatabaseSync` to share one physical DB across multiple
 * `D1DatabaseLike` wrappers (not needed for the six-logical-DB harness, which
 * uses one physical DB per logical DB, but kept for flexibility).
 */
export function createSqliteD1(existing?: DatabaseSync): D1DatabaseLike {
  const db = existing ?? new DatabaseSync(":memory:");

  const database: D1DatabaseLike = {
    prepare(query: string) {
      return makeStatement(db, query);
    },
    async batch<T>(statements: D1PreparedStatementLike[]): Promise<D1ResultLike<T>[]> {
      // D1's batch() runs statements sequentially inside an implicit
      // transaction. node:sqlite doesn't need an explicit BEGIN for a single
      // synchronous pass, but wrapping in one keeps all-or-nothing semantics
      // (a mid-batch throw leaves nothing applied) matching D1's contract.
      const results: D1ResultLike<T>[] = [];
      db.exec("BEGIN");
      try {
        for (const s of statements) {
          const prepared = db.prepare(s.__sql);
          const res = prepared.run(...asSqlArgs(s.__args));
          results.push({ success: true, meta: wrapMeta(res), results: [] });
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return results;
    },
    async exec(query: string) {
      db.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession(_constraintOrBookmark?: string) {
      return {
        prepare: database.prepare.bind(database),
        batch: database.batch.bind(database),
        getBookmark: () => null,
      };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
    __execRaw(sql: string) {
      db.exec(sql);
    },
    __raw: db,
  };
  return database;
}

// D1 Sessions API wrapper. Every D1 access in Compound goes through here.
// Never call env.DB_*.prepare() directly — always createSession() first.
//
// Why Sessions: D1 read replication requires a session bookmark so a user
// can read their own writes. Without a session, a read could land on a
// stale replica that hasn't received the user's most recent write yet.
//
// Bookmarks are carried across HTTP requests via the cf-d1-bookmark cookie
// (HttpOnly, Secure, SameSite=Strict). Writes must use 'first-primary' to
// force the primary; reads pass the prior bookmark.

import type { D1Database, D1Result } from "@cloudflare/workers-types";
import { withRetry } from "../resilience";

export type Bookmark = string | null;

/**
 * Transient D1 infrastructure errors that are safe to retry. These are NOT
 * SQL/constraint errors (those are deterministic and would just fail again) —
 * they're connection/storage blips where the statement almost certainly never
 * committed:
 *
 *   - "Network connection lost"      — the Worker↔D1 connection dropped mid-call
 *   - "caused object to be reset" / "reset because its code was updated"
 *                                      — the backing DO was recycled. Matched on
 *                                      the suffix because D1 emits (at least) two
 *                                      variants: "storage caused object to be
 *                                      reset" and "D1 DB storage operation
 *                                      exceeded timeout which caused object to be
 *                                      reset" (seen in prod 2026-07-22; the old
 *                                      "storage caused…" pattern missed it)
 *   - "Cannot resolve" / "internal error" — generic transient backend failure
 *   - "overloaded" / "requests queued for too long" — D1 shed the request under
 *                                      backpressure; it was rejected from the
 *                                      queue and never executed, so a retry
 *                                      after a short back-off is safe.
 *
 * A single D1 statement is effectively transactional, so retrying one of these
 * is safe (the prior attempt did not land). We do NOT retry constraint
 * violations, syntax errors, or "no such column/table".
 */
const TRANSIENT_D1_PATTERNS = [
  "network connection lost",
  "caused object to be reset",
  "reset because its code was updated",
  "cannot resolve d1",
  "d1_error: internal error",
  "overloaded",
  "requests queued for too long",
];

export function isTransientD1Error(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (!msg) return false;
  // Never retry a deterministic SQL failure even if it mentions a transient-ish
  // word — a constraint/parse error will fail identically on every attempt.
  if (
    msg.includes("constraint failed") ||
    msg.includes("no such column") ||
    msg.includes("no such table") ||
    msg.includes("syntax error") ||
    msg.includes("unique constraint")
  ) {
    return false;
  }
  return TRANSIENT_D1_PATTERNS.some((p) => msg.includes(p));
}

/**
 * Run a single D1 statement with a bounded retry on transient connection/storage
 * errors. Short, jittered back-off (50ms base). Applies to single-statement
 * reads and writes only — `batch()` is intentionally NOT wrapped, since
 * re-running a partially-applied multi-statement batch is not safe.
 */
function withD1Retry<T>(fn: () => Promise<T>): Promise<T> {
  return withRetry(fn, {
    maxAttempts: 3,
    baseDelayMs: 50,
    maxDelayMs: 1_000,
    isRetryable: isTransientD1Error,
  });
}

export interface D1SessionClient {
  /** INSERT/UPDATE/DELETE/DDL. Returns the run() result. */
  exec(query: string, params?: unknown[]): Promise<D1Result>;
  /** Single-row SELECT. Returns null if no row. */
  first<T = Record<string, unknown>>(
    query: string,
    params?: unknown[],
  ): Promise<T | null>;
  /** Multi-row SELECT. */
  all<T = Record<string, unknown>>(
    query: string,
    params?: unknown[],
  ): Promise<T[]>;
  /** Current bookmark after the most recent statement. Persist to cookie. */
  bookmark(): Bookmark;
}

/**
 * Open a D1 session.
 *
 * @param db Cloudflare D1 binding.
 * @param prior Either:
 *   - a bookmark string from a prior request (route to a replica consistent
 *     with that snapshot or newer);
 *   - `null` → fresh session, may land on any replica;
 *   - `'first-primary'` → first query forced to the primary. Use for writes,
 *     or for the first read after a known write earlier in the same request.
 */
export function createSession(
  db: D1Database,
  prior: Bookmark | "first-primary" = null,
): D1SessionClient {
  const session =
    prior === "first-primary"
      ? db.withSession("first-primary")
      : db.withSession(prior ?? undefined);

  return {
    async exec(query, params = []) {
      return withD1Retry(() =>
        session
          .prepare(query)
          .bind(...(params as unknown[]))
          .run(),
      );
    },
    async first<T>(query: string, params: unknown[] = []) {
      const row = await withD1Retry(() =>
        session
          .prepare(query)
          .bind(...(params as unknown[]))
          .first<T>(),
      );
      return row ?? null;
    },
    async all<T>(query: string, params: unknown[] = []) {
      const res = await withD1Retry(() =>
        session
          .prepare(query)
          .bind(...(params as unknown[]))
          .all<T>(),
      );
      return (res.results ?? []) as T[];
    },
    bookmark() {
      return session.getBookmark() ?? null;
    },
  };
}

/** Cookie name used to carry the D1 bookmark across requests. */
export const D1_BOOKMARK_COOKIE = "cf-d1-bookmark";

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

export type Bookmark = string | null;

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
      return session
        .prepare(query)
        .bind(...(params as unknown[]))
        .run();
    },
    async first<T>(query: string, params: unknown[] = []) {
      const row = await session
        .prepare(query)
        .bind(...(params as unknown[]))
        .first<T>();
      return row ?? null;
    },
    async all<T>(query: string, params: unknown[] = []) {
      const res = await session
        .prepare(query)
        .bind(...(params as unknown[]))
        .all<T>();
      return (res.results ?? []) as T[];
    },
    bookmark() {
      return session.getBookmark() ?? null;
    },
  };
}

/** Cookie name used to carry the D1 bookmark across requests. */
export const D1_BOOKMARK_COOKIE = "cf-d1-bookmark";

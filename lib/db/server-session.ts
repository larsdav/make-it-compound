/**
 * Server-side D1 Sessions API helpers for Server Actions and App Router API routes.
 *
 * Use `openWriteSession` for any path that performs writes (INSERT/UPDATE/DELETE).
 * Use `openReadSession` for read-only paths that must see the caller's own prior write.
 * Call `flushBookmark` before returning from any action/route that did a write, so the
 * user's next request is routed to a replica consistent with the write.
 */

import { cookies } from "next/headers";
import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";
import { D1_BOOKMARK_COOKIE } from "./session-db";

/**
 * Common interface satisfied by both D1Database and D1DatabaseSession.
 * Shared mutation helpers accept this type so the same SQL runs regardless
 * of whether the caller is a Server Action or an API route.
 */
export interface D1Queryable {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

/**
 * Open a write session on a D1 binding. The first query is forced to the
 * primary, ensuring the write lands on the authoritative node.
 */
export function openWriteSession(db: D1Database): D1Queryable & { getBookmark(): string | null | undefined } {
  return db.withSession("first-primary");
}

/**
 * Open a read session on a D1 binding, replaying the caller's prior bookmark
 * (from the `cf-d1-bookmark` cookie) so reads land on a replica that has
 * seen all the caller's prior writes. Falls back to any replica when no
 * bookmark cookie is present.
 */
export async function openReadSession(db: D1Database): Promise<D1Queryable & { getBookmark(): string | null | undefined }> {
  const cookieStore = await cookies();
  const prior = cookieStore.get(D1_BOOKMARK_COOKIE)?.value;
  return db.withSession(prior ?? undefined);
}

/**
 * Persist the latest bookmark from one or more sessions to the
 * `cf-d1-bookmark` HttpOnly cookie so the next request can resume from
 * the same point in the replication log.
 *
 * Call this before every `return` in a Server Action or API route that
 * performed at least one write. It is a no-op when no session has a bookmark
 * (e.g. the write never touched the DB or the binding does not support sessions).
 */
export async function flushBookmark(
  ...sessions: Array<{ getBookmark(): string | null | undefined }>
): Promise<void> {
  let bookmark: string | undefined;
  for (const s of sessions) bookmark = s.getBookmark() ?? bookmark;
  if (!bookmark) return;
  const cookieStore = await cookies();
  cookieStore.set(D1_BOOKMARK_COOKIE, bookmark, {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    maxAge: 86400,
    path: "/",
  });
}

// Public surface for the DB layer.
//
// Routes should construct exactly ONE of CustomerDB / CoachDB / AdminDB per
// request, using factory functions from lib/middleware/auth.ts. Never import
// the wrangler bindings directly into a route handler.

export { createSession, D1_BOOKMARK_COOKIE } from "./session-db";
export type {
  Bookmark,
  D1SessionClient,
} from "./session-db";

export { openWriteSession, openReadSession, flushBookmark } from "./server-session";
export type { D1Queryable } from "./server-session";

export { CustomerDB, AccessDeniedError } from "./customer-db";
export { CoachDB } from "./coach-db";
export { AdminDB } from "./admin-db";
export type { AdminPrincipal } from "./admin-db";

export { CacheService } from "./cache-service";

export { LedgerRouter } from "./ledger-router";
export type { LedgerShard } from "./ledger-router";

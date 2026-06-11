/**
 * API envelope types for the Compound REST surface (`/api/*`).
 *
 * The wire shapes for domain resources live in the repo-root
 * `schemas/api/responses.ts` (single source of truth — server routes
 * `satisfies` these, mobile imports the types). This file only adds the
 * cross-cutting envelope pieces that file doesn't cover.
 */

/**
 * Error body returned by every route that uses `apiError()`
 * (lib/api-error.ts): `{ error, code?, issues? }`. `code` is a stable
 * machine-readable slug clients may branch on — never renamed.
 */
export interface ApiErrorBody {
  error:   string;
  code?:   string;
  issues?: unknown;
  /** Well-known extra fields (e.g. `stepUpUrl`) merged in via `apiError`'s
   *  `extra` option. */
  [key: string]: unknown;
}

/** Stable error codes emitted by the `lib/api-error.ts` helpers. */
export type ApiErrorCode =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "bad_request"
  | "rate_limited"
  | "server_error"
  | (string & {});

export type { AskResponse } from "../../../schemas/api/responses";

/**
 * Cursor pagination contract used by list endpoints
 * (e.g. GET /api/transactions). `nextCursor` is opaque — pass it back
 * verbatim; null means last page.
 */
export interface CursorPage<T> {
  items:      T[];
  nextCursor: string | null;
}

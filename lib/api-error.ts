/**
 * Standardized API error responses.
 *
 * Every `/api/*` route should return errors via `apiError()` so the wire
 * shape is consistent: `{ error: string, code?: string, issues?: unknown }`.
 *
 * Rules:
 *   • `message` is user-safe — never include stack frames, env names, or
 *     internal IDs. Generic phrases ("Unauthorized", "Not found") preferred.
 *   • `code` is a stable machine-readable slug the client can branch on.
 *   • `issues` is reserved for Zod `safeParse` error shapes on 400s.
 *   • Never echo back raw `err.message` from caught exceptions — pass a
 *     curated message and let the caller log the original separately.
 */

import { NextResponse } from "next/server";

export interface ApiErrorOptions {
  code?:    string;
  issues?:  unknown;
  headers?: HeadersInit;
  /** Arbitrary extra fields merged into the response body (e.g. stepUpUrl).
   *  Use sparingly — only for well-known client-consumed keys that can't fit
   *  into the standard `code`/`issues` slots. */
  extra?:   Record<string, unknown>;
}

export function apiError(
  status:  number,
  message: string,
  opts:    ApiErrorOptions = {},
): NextResponse {
  const body: Record<string, unknown> = { error: message };
  if (opts.code)    body.code   = opts.code;
  if (opts.issues)  body.issues = opts.issues;
  if (opts.extra)   Object.assign(body, opts.extra);
  return NextResponse.json(body, { status, headers: opts.headers });
}

export const unauthorized = (msg = "Unauthorized") =>
  apiError(401, msg, { code: "unauthorized" });

export const forbidden = (msg = "Forbidden") =>
  apiError(403, msg, { code: "forbidden" });

export const notFound = (msg = "Not found") =>
  apiError(404, msg, { code: "not_found" });

export const badRequest = (msg = "Bad request", issues?: unknown) =>
  apiError(400, msg, { code: "bad_request", issues });

export const rateLimited = (retryAfterSec: number, msg = "Too many requests") =>
  apiError(429, msg, {
    code:    "rate_limited",
    headers: { "Retry-After": String(retryAfterSec) },
  });

export const serverError = (msg = "Internal server error") =>
  apiError(500, msg, { code: "server_error" });

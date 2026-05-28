/**
 * Validation middleware for API route handlers.
 *
 * Provides three helpers:
 *   • validateBody(req, schema)        → parses JSON body against a Zod schema
 *   • validateQuery(searchParams, schema) → parses URL search params
 *   • validateResponse(value, schema)  → asserts an outgoing payload matches its contract
 *
 * Each returns a discriminated union { ok: true, data } | { ok: false, response }
 * so the route handler can early-return the structured 400 without having to
 * format error messages by hand.
 *
 * Usage:
 *   const parsed = await validateBody(req, subscribeRequestSchema);
 *   if (!parsed.ok) return parsed.response;
 *   const { email, firstName } = parsed.data;
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/log";

const log = logger.child({ module: "validate" });

export interface ValidationIssue {
  path:    string;
  message: string;
}

export interface ValidationSuccess<T> {
  ok:   true;
  data: T;
}

export interface ValidationFailure {
  ok:       false;
  response: NextResponse;
  issues:   ValidationIssue[];
}

export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path:    issue.path.length > 0 ? issue.path.join(".") : "(body)",
    message: issue.message,
  }));
}

function buildErrorResponse(
  message: string,
  status: number,
  issues?: ValidationIssue[],
): NextResponse {
  return NextResponse.json(
    issues ? { error: message, issues } : { error: message },
    { status },
  );
}

// ── Body validation ───────────────────────────────────────────────────────────

/**
 * Parse and validate a JSON request body against the given Zod schema.
 *
 * Returns a discriminated union — call sites should early-return the
 * `response` field on failure rather than building their own error.
 *
 * Refuses bodies larger than `maxBytes` (default 64 KiB) to bound memory.
 */
export async function validateBody<T extends z.ZodTypeAny>(
  req: NextRequest,
  schema: T,
  options: { maxBytes?: number } = {},
): Promise<ValidationResult<z.infer<T>>> {
  const maxBytes = options.maxBytes ?? 64 * 1024;

  // Reject oversize bodies before parsing
  const contentLength = req.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > maxBytes) {
    return {
      ok:       false,
      issues:   [{ path: "(body)", message: `Request body exceeds ${maxBytes} bytes.` }],
      response: buildErrorResponse("Request body too large.", 413),
    };
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return {
      ok:       false,
      issues:   [{ path: "(body)", message: "Body is not valid JSON." }],
      response: buildErrorResponse("Invalid JSON.", 400),
    };
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = formatIssues(result.error);
    return {
      ok: false,
      issues,
      response: buildErrorResponse("Validation failed.", 400, issues),
    };
  }

  return { ok: true, data: result.data };
}

// ── Query / search-param validation ───────────────────────────────────────────

/**
 * Validate URL search parameters against a Zod schema.
 * `URLSearchParams` is converted to a plain object first; repeating keys
 * are collapsed to their last value.
 */
export function validateQuery<T extends z.ZodTypeAny>(
  searchParams: URLSearchParams,
  schema: T,
): ValidationResult<z.infer<T>> {
  const obj: Record<string, string> = {};
  for (const [k, v] of searchParams.entries()) obj[k] = v;

  const result = schema.safeParse(obj);
  if (!result.success) {
    const issues = formatIssues(result.error);
    return {
      ok: false,
      issues,
      response: buildErrorResponse("Invalid query parameters.", 400, issues),
    };
  }
  return { ok: true, data: result.data };
}

// ── Response validation (defensive) ───────────────────────────────────────────

/**
 * Validate an outgoing payload against its declared response schema.
 *
 * Use this in tests and in dev to catch contract drift between the schema
 * and the handler. In production we don't want to fail a successful request
 * just because the schema doesn't match exactly — call with `{ throwOnFail: false }`
 * to log and continue.
 */
export function validateResponse<T extends z.ZodTypeAny>(
  value: unknown,
  schema: T,
  options: { throwOnFail?: boolean } = {},
): z.infer<T> {
  const throwOnFail = options.throwOnFail ?? process.env.NODE_ENV !== "production";
  const result = schema.safeParse(value);

  if (result.success) return result.data;

  if (throwOnFail) {
    const summary = formatIssues(result.error)
      .map((i) => `  • ${i.path}: ${i.message}`)
      .join("\n");
    throw new Error(`Response failed schema validation:\n${summary}`);
  }

  // Production fallback: return the raw value so the request still succeeds,
  // but log so an alert can be triggered.
  log.error("response_schema_failed", { issues: formatIssues(result.error) });
  return value as z.infer<T>;
}

// ── Plain-object input validation (Server Actions) ────────────────────────────

/**
 * Validate a plain JS object — for use inside Server Actions where there
 * is no NextRequest. Returns `{ ok: true, data } | { ok: false, error, issues }`.
 */
export function validateInput<T extends z.ZodTypeAny>(
  input: unknown,
  schema: T,
):
  | { ok: true; data: z.infer<T> }
  | { ok: false; error: string; issues: ValidationIssue[] } {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = formatIssues(result.error);
    return {
      ok:     false,
      error:  issues[0]?.message ?? "Invalid input.",
      issues,
    };
  }
  return { ok: true, data: result.data };
}

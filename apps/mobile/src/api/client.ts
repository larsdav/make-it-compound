/**
 * Authenticated fetch wrapper for the Compound REST API.
 *
 * Every request that targets the server gets the user's Supabase access
 * token as `Authorization: Bearer <jwt>`. The token comes from the
 * Supabase SDK's session — it's transparently refreshed by the SDK in
 * the background, so the only thing we do here is read the current
 * value before each request.
 *
 * Errors are normalised to `ApiError` (status + message + optional
 * code/issues from the server's `apiError()` shape) so screens can
 * branch on a stable contract.
 */

import { supabase, apiBaseUrl } from "@/auth/supabase";

// Module-scope helper hoisted above api() so apiText() can use it too.

export class ApiError extends Error {
  status: number;
  code?:  string;
  issues?: unknown;

  constructor(status: number, message: string, opts: { code?: string; issues?: unknown } = {}) {
    super(message);
    this.name   = "ApiError";
    this.status = status;
    this.code   = opts.code;
    this.issues = opts.issues;
  }
}

interface FetchOptions {
  method?:  "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?:    unknown;
  /** Skip Authorization header (for the version-gate endpoint, etc). */
  unauthed?: boolean;
  signal?:  AbortSignal;
}

async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Variant of api() that returns the raw response body instead of parsing
 * as JSON. Used by endpoints that return CSV / PDF / text streams.
 */
export async function apiText(path: string, opts: FetchOptions = {}): Promise<{ rawText: string }> {
  const headers: Record<string, string> = { Accept: "text/csv, text/plain, */*" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (!opts.unauthed) {
    const token = await getAccessToken();
    if (!token) throw new ApiError(401, "Not signed in", { code: "no_session" });
    headers.Authorization = `Bearer ${token}`;
  }
  const url = path.startsWith("http") ? path : apiBaseUrl.replace(/\/$/, "") + path;
  const res = await fetch(url, {
    method:  opts.method ?? "GET",
    headers,
    body:    opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal:  opts.signal,
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Export failed (${res.status})`);
  }
  return { rawText: await res.text() };
}

export async function api<T>(path: string, opts: FetchOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Accept": "application/json",
  };
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (!opts.unauthed) {
    const token = await getAccessToken();
    if (!token) {
      throw new ApiError(401, "Not signed in", { code: "no_session" });
    }
    headers["Authorization"] = `Bearer ${token}`;
  }

  const url = path.startsWith("http") ? path : apiBaseUrl.replace(/\/$/, "") + path;
  const res = await fetch(url, {
    method:  opts.method ?? "GET",
    headers,
    body:    opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal:  opts.signal,
  });

  if (!res.ok) {
    let parsed: { error?: string; code?: string; issues?: unknown } = {};
    try { parsed = await res.json(); } catch { /* non-JSON error */ }
    throw new ApiError(
      res.status,
      parsed.error ?? `Request failed (${res.status})`,
      { code: parsed.code, issues: parsed.issues },
    );
  }

  // Routes that return 204 / empty body shouldn't crash JSON.parse.
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

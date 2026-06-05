/**
 * Authenticated fetch wrapper for the Compound REST API.
 *
 * Every request that targets the server gets the user's Supabase access
 * token as `Authorization: Bearer <jwt>`. The token comes from the
 * Supabase SDK's session — it's transparently refreshed by the SDK in
 * the background, so the only thing we do here is read the current
 * value before each request.
 *
 * Hardening over a bare fetch:
 *   - 30s default timeout via AbortSignal.timeout merged with any
 *     caller-supplied signal — flaky cell networks don't leave promises
 *     hanging forever.
 *   - On 401 with a known session, force a session refresh and retry
 *     once. Closes the race where the access token expired between
 *     the SDK's background refresh and our request.
 *   - `Idempotency-Key` auto-stamped on mutations (POST/PATCH/PUT) so
 *     a network retry can't double-apply (transfer, cover, roundup, etc).
 *
 * Errors are normalised to `ApiError` (status + message + optional
 * code/issues from the server's `apiError()` shape) so screens can
 * branch on a stable contract.
 */

import { supabase, apiBaseUrl } from "@/auth/supabase";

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
  /** Override the default 30s timeout. Pass `0` to disable. */
  timeoutMs?: number;
  /**
   * Explicit idempotency key. If omitted, mutations auto-generate one.
   * Callers SHOULD pass a stable key when the same logical action might
   * be retried by the user (e.g. retry button) — that way the second
   * attempt collapses to the first server-side.
   */
  idempotencyKey?: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;

async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

function isMutation(method: string): boolean {
  return method === "POST" || method === "PATCH" || method === "PUT";
}

function newIdempotencyKey(): string {
  // 16 bytes hex via Math.random — adequate for server-side dedup.
  // Crypto.randomUUID is available in newer Hermes but we don't want to
  // depend on it from a shared client helper.
  let out = "";
  for (let i = 0; i < 32; i++) out += ((Math.random() * 16) | 0).toString(16);
  return out;
}

function mergeSignals(
  signals: Array<AbortSignal | undefined>,
): AbortSignal {
  const real = signals.filter((s): s is AbortSignal => !!s);
  if (real.length === 1) return real[0]!;
  // Node + RN both expose AbortSignal.any in recent runtimes.
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(real);
  }
  // Polyfill: forward abort from any source.
  const ctl = new AbortController();
  for (const s of real) {
    if (s.aborted) { ctl.abort(s.reason); break; }
    s.addEventListener("abort", () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

async function doFetch(
  path: string,
  opts: FetchOptions,
  retryOn401: boolean,
): Promise<Response> {
  const method = opts.method ?? "GET";
  const headers: Record<string, string> = { "Accept": "application/json" };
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
  if (isMutation(method)) {
    headers["Idempotency-Key"] = opts.idempotencyKey ?? newIdempotencyKey();
  }

  const url = path.startsWith("http") ? path : apiBaseUrl.replace(/\/$/, "") + path;
  // Hermes (RN's JS engine) does NOT implement AbortSignal.timeout(), so we
  // drive the timeout from a manual AbortController + setTimeout instead.
  // `timedOut` lets us distinguish a timeout from a caller-initiated abort.
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let signal = opts.signal;
  let timedOut = false;
  if (timeoutMs > 0) {
    const timeoutCtl = new AbortController();
    timeoutId = setTimeout(() => { timedOut = true; timeoutCtl.abort(); }, timeoutMs);
    signal = mergeSignals([opts.signal, timeoutCtl.signal]);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body:    opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal,
    });
  } catch (err) {
    // AbortError from our timeout → surface as a friendly ApiError so callers
    // can branch on `error.code === 'timeout'`.
    if (timedOut || (err instanceof Error && err.name === "AbortError")) {
      throw new ApiError(0, "Request timed out", { code: "timeout" });
    }
    throw err;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }

  if (res.status === 401 && retryOn401 && !opts.unauthed) {
    // Stale access token mid-flight. Refresh + retry once.
    const { data, error } = await supabase.auth.refreshSession();
    if (error || !data.session) {
      // Refresh failed — surface 401 so the app bounces to sign-in.
      return res;
    }
    return doFetch(path, opts, false);
  }

  return res;
}

/**
 * Variant of api() that returns the raw response body instead of parsing
 * as JSON. Used by endpoints that return CSV / PDF / text streams.
 */
export async function apiText(path: string, opts: FetchOptions = {}): Promise<{ rawText: string }> {
  const res = await doFetch(path, opts, true);
  if (!res.ok) {
    throw new ApiError(res.status, `Export failed (${res.status})`);
  }
  return { rawText: await res.text() };
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encode bytes to base64 without relying on Buffer/btoa (Hermes lacks both). */
function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? B64_ALPHABET[b2 & 0x3f] : "=";
  }
  return out;
}

/**
 * Variant of api() for binary downloads (PDF). Returns the body base64-encoded
 * so it can be handed straight to expo-file-system's Base64 write. Bearer auth
 * + 401-refresh are inherited from doFetch.
 */
export async function apiBinaryBase64(path: string, opts: FetchOptions = {}): Promise<string> {
  const res = await doFetch(path, opts, true);
  if (!res.ok) {
    throw new ApiError(res.status, `Download failed (${res.status})`);
  }
  const buf = await res.arrayBuffer();
  return bytesToBase64(new Uint8Array(buf));
}

export async function api<T>(path: string, opts: FetchOptions = {}): Promise<T> {
  const res = await doFetch(path, opts, true);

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

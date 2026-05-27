/**
 * Shared HTTP-request helpers.
 */

/**
 * Extract the client IP from a request's headers. Cloudflare populates
 * `cf-connecting-ip` for every request; we fall back to the first entry
 * in `x-forwarded-for` if it's missing (e.g. tests that don't set the CF
 * header). Returns `"unknown"` when neither is present so callers can
 * always use the result as a rate-limit key.
 */
export function getClientIp(headers: Headers): string {
  return (
    headers.get("cf-connecting-ip") ??
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

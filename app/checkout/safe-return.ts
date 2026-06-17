/**
 * Sanitize a post-checkout `return` target to a same-origin internal PATH.
 *
 * Open-redirect guard: /checkout is public by design and `return` comes straight
 * from a query param, so an attacker can craft `?return=https://evil.com`. We
 * accept ONLY a root-relative path — it must start with a single "/", and must
 * not be protocol-relative ("//host") or a backslash trick ("/\\host") that
 * browsers normalise to a cross-origin URL. Anything else falls back to /app.
 *
 * No `window` access so both the server page and the client component can share
 * it. The client still prefixes the current origin; this never yields an
 * off-origin destination.
 */
export function safeReturnPath(url: string | null | undefined): string {
  if (!url || !url.startsWith("/")) return "/app";
  if (url.startsWith("//") || url.startsWith("/\\")) return "/app";
  return url;
}

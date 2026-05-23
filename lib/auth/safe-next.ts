/**
 * Shared validator for the `?next=` query param used by auth redirects.
 *
 * `next/navigation`'s `redirect()` (and `NextResponse.redirect()`) will
 * happily follow an absolute URL, so an unvalidated `?next=https://evil.com`
 * after the auth callback or an MFA challenge is a classic phishing /
 * credential-harvest primitive. This helper forces same-origin paths only:
 *
 *   ✓  /app
 *   ✓  /app/settings?tab=billing
 *   ✗  https://evil.com
 *   ✗  //evil.com               (protocol-relative)
 *   ✗  /\\evil.com               (browser-normalized to a host)
 *   ✗  javascript:alert(1)
 *
 * Returns `fallback` (default `"/app"`) for anything that doesn't match.
 */
export function safeNextPath(raw: string | null | undefined, fallback = "/app"): string {
  if (!raw) return fallback;
  // Must start with a single forward slash and contain only path/query chars.
  // Reject the leading `//` and `/\` forms that some browsers parse as a host.
  if (!/^\/(?![\/\\])[A-Za-z0-9/_\-?&=%.~]*$/.test(raw)) return fallback;
  return raw;
}

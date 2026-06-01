/**
 * Returns the public URL for an R2 object key.
 *
 * In production:  https://assets.makeitcompound.com/<key>
 * In dev:         https://dev-assets.makeitcompound.com/<key>
 * Fallback:       /api/r2/<key>  (local dev without the env var set)
 */
export function r2Url(key: string): string {
  const base = process.env.NEXT_PUBLIC_R2_PUBLIC_URL;
  if (base) return `${base}/${key}`;
  return `/api/r2/${key}`;
}

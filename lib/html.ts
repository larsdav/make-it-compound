/**
 * Minimal HTML escaping for user-supplied text injected into HTML email
 * bodies. Deliberately not a full HTML sanitizer — the only thing we
 * compose at runtime is plain-text user input substituted into a known
 * template, so we just need to neutralize the five characters that can
 * break out of an attribute or text node.
 */
export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#039;");
}

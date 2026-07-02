/**
 * Live-session "follow the coach" path allowlist — pure, extracted from
 * hooks/useSessionFollow.ts so the SECURITY property (a compromised realtime
 * payload can never navigate the client outside the app zone) is unit-tested
 * in the node vitest env.
 *
 * Only these exact web /app paths are ever followed, each mapped to its
 * mobile expo-router href. Anything else — external URLs, other zones,
 * traversal tricks, unlisted /app screens — resolves to null (ignored).
 */

/** Maps web /app paths pushed by the coach to mobile expo-router hrefs. */
export const SESSION_FOLLOW_PATHS: Record<string, string> = {
  "/app":              "/(app)/",
  "/app/budget":       "/(app)/budget",
  "/app/transactions": "/(app)/transactions",
  "/app/goals":        "/(app)/goals",
  "/app/bills":        "/(app)/bills",
  "/app/reports":      "/(app)/reports",
  "/app/analytics":    "/(app)/analytics",
  "/app/forecast":     "/(app)/forecast",
};

/** Exact-match lookup only — no normalization, no prefix matching. */
export function sessionFollowHref(webPath: string | null | undefined): string | null {
  if (!webPath) return null;
  return SESSION_FOLLOW_PATHS[webPath] ?? null;
}

import { headers } from "next/headers";

/**
 * Pre-paint dark-mode class stamping for the PORTAL zones ((app)/(coach)/(admin)).
 *
 * The root layout used to read the `x-mic-theme` header and render the `dark`
 * class on <html> server-side — but `headers()` in the ROOT layout marks every
 * route in the app dynamic (catching the build-time DYNAMIC_SERVER_USAGE throw
 * does not undo the dynamic classification), which silently forced the whole
 * marketing site into per-request SSR (2026-07-08 SEO audit; the route table
 * had zero static marketing pages). The root layout is now static-friendly and
 * this component — mounted only by the three portal layouts, which are
 * per-request dynamic anyway — restores flash-free dark mode there.
 *
 * It emits a tiny inline script at the top of the portal tree; browsers
 * execute inline scripts synchronously during parsing, so the class lands on
 * <html> before any portal content paints. ThemeProvider then owns the class
 * after hydration (it toggles documentElement.classList on mount/changes).
 * The script carries the per-request CSP nonce (portal zones use the
 * nonce/strict-dynamic policy — see lib/csp.ts).
 *
 * Cookie "dark"  → add the class immediately.
 * "system"       → match the OS via matchMedia (an improvement over the old
 *   root-layout behavior, which left system-dark users with a light→dark
 *   flash on every full load; safe because an explicit "system" cookie means
 *   ThemeProvider will resolve to the same matchMedia answer on mount).
 * "light"/absent → no script. Absent deliberately does nothing: ThemeProvider
 *   falls back to localStorage in that case, which this script can't see, so
 *   guessing here could paint a class the provider immediately reverts.
 */
export default async function PortalThemeScript() {
  const h = await headers();
  const theme = h.get("x-mic-theme");
  const cspNonce =
    h.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1] ?? "";

  if (theme !== "dark" && theme !== "system") return null;

  const js =
    theme === "dark"
      ? "document.documentElement.classList.add('dark');"
      : "if(window.matchMedia('(prefers-color-scheme: dark)').matches)document.documentElement.classList.add('dark');";

  return (
    <script
      nonce={cspNonce || undefined}
      dangerouslySetInnerHTML={{ __html: js }}
    />
  );
}

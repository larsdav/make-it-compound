import fs from "fs";
import path from "path";
import { isMarketingCspPath } from "@/lib/csp";

/**
 * Structural guard for the static-marketing CSP zone (lib/csp.ts
 * isMarketingCspPath).
 *
 * THE INVARIANT: any app/(main) route that can serve a PRERENDERED body MUST
 * classify as a marketing path. Prerendered HTML is baked without a nonce; if
 * middleware serves it under the per-request-nonce CSP, 'strict-dynamic'
 * blocks EVERY script on the page — no hydration, dead forms, dead
 * calculators. This shipped broken twice: the whole /app/* surface during the
 * SRI-only experiment (see lib/csp.ts history note) and /coaches/toolkit +
 * /tools/* on 2026-07-09, both added after the 2026-07-07 CSP split without a
 * matching isMarketingCspPath entry.
 *
 * This test walks app/(main) so the failure mode becomes a red test instead
 * of a prod incident: every page must either classify as marketing or be
 * listed in NONCE_TIER_EXCEPTIONS below with a reason.
 */

/**
 * Routes that deliberately KEEP the per-request-nonce CSP. Only routes that
 * are per-request dynamic (never serve a prerendered body) belong here — for
 * them the strong policy costs nothing and covers UGC/session surfaces.
 * Adding an entry is a security-posture decision: confirm the page can never
 * be prerendered/ISR'd (explicit force-dynamic, or an unconditional
 * per-request data read like /c/[slug]'s D1 lookup).
 */
const NONCE_TIER_EXCEPTIONS = new Set<string>([
  // Public coach landing page — renders coach-authored bios (UGC) and reads
  // D1 per request (no generateStaticParams), so it is dynamic anyway.
  "/c/[slug]",
]);

const MAIN_DIR = path.join(process.cwd(), "app", "(main)");

/** Recursively collect route patterns (with [param] segments intact) for
 *  every page.tsx under app/(main). Private folders (_home) and route groups
 *  ((group)) don't contribute URL segments. */
function collectRoutes(dir: string, segments: string[] = []): string[] {
  const routes: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue; // private folder, not a route
      const next = entry.name.startsWith("(") && entry.name.endsWith(")")
        ? segments // route group — no URL segment
        : [...segments, entry.name];
      routes.push(...collectRoutes(path.join(dir, entry.name), next));
    } else if (entry.name === "page.tsx") {
      routes.push(`/${segments.join("/")}` || "/");
    }
  }
  return routes;
}

/** Substitute dynamic segments with a plausible value so prefix matching in
 *  isMarketingCspPath sees a real-shaped path. */
function toConcretePath(routePattern: string): string {
  return routePattern.replace(/\[[^\]]+\]/g, "example-slug");
}

function isForceDynamic(routePattern: string): boolean {
  const file = path.join(
    MAIN_DIR,
    ...routePattern.split("/").filter(Boolean),
    "page.tsx",
  );
  const src = fs.readFileSync(file, "utf8");
  return /export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/.test(src);
}

describe("static marketing CSP zone covers all prerenderable app/(main) pages", () => {
  const routes = collectRoutes(MAIN_DIR);

  it("found the (main) route tree", () => {
    // If the walk breaks (dir moved/renamed) every other assertion would
    // vacuously pass — pin a floor well below the real count.
    expect(routes.length).toBeGreaterThan(20);
  });

  it.each(routes.filter((r) => !NONCE_TIER_EXCEPTIONS.has(r)))(
    "%s classifies as marketing (or must be a documented nonce-tier exception)",
    (route) => {
      if (isForceDynamic(route)) return; // per-request dynamic — nonce tier is safe + stronger
      expect(isMarketingCspPath(toConcretePath(route))).toBe(true);
    },
  );

  it.each([...NONCE_TIER_EXCEPTIONS])(
    "exception %s stays on the per-request-nonce tier",
    (route) => {
      expect(isMarketingCspPath(toConcretePath(route))).toBe(false);
    },
  );

  it("never classifies portal/session surfaces as marketing", () => {
    for (const p of [
      "/app", "/app/budget", "/coach", "/coach/clients", "/admin",
      "/checkout", "/signup", "/login", "/c/some-coach", "/r/ABC123",
      "/share/xyz", "/api/subscribe",
    ]) {
      expect(isMarketingCspPath(p)).toBe(false);
    }
  });

  it("pins the 2026-07-09 regression routes as marketing", () => {
    for (const p of [
      "/coaches/toolkit", "/coaches/toolkit/kit",
      "/tools", "/tools/debt-payoff-calculator",
      "/tools/50-30-20-calculator", "/tools/budget-method-quiz",
    ]) {
      expect(isMarketingCspPath(p)).toBe(true);
    }
  });
});

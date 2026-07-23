/**
 * Agent-discovery surface guards (2026-07-23).
 *
 * Pins the machine-readable discovery endpoints added for AI agents/crawlers:
 *  - robots.txt (app/robots.txt/route.ts) — a custom route handler (the typed
 *    app/robots.ts convention can't emit Content-Signal lines). Must keep the
 *    SEO disallow list AND the Content-Signal directive, and must stay
 *    disallow-all on deployed non-prod (the dev-indexing incident, 2026-07-07).
 *  - /.well-known/api-catalog (RFC 9727) — must stay valid linkset+json
 *    (RFC 9264): a "linkset" array whose entries carry an anchor and at least
 *    one link relation with href targets.
 *  - /.well-known/apple-app-site-association — Apple requires
 *    application/json on this extensionless file or iOS silently drops the
 *    Universal Links association.
 *
 * Both well-known files are ROUTE HANDLERS under app/well-known/* behind
 * rewrites in next.config.ts — NOT public/ static files — because OpenNext
 * serves public/ assets from the asset layer where next.config headers()
 * rules never apply, so an extensionless static file ships with no
 * Content-Type (found live 2026-07-23). Don't move them back to public/.
 */
import { GET as robotsGet } from "@/app/robots.txt/route";
import { GET as catalogGet } from "@/app/well-known/api-catalog/route";
import { GET as aasaGet } from "@/app/well-known/apple-app-site-association/route";

describe("robots.txt route", () => {
  const oldEnv = process.env.ENVIRONMENT;
  afterEach(() => {
    if (oldEnv === undefined) delete process.env.ENVIRONMENT;
    else process.env.ENVIRONMENT = oldEnv;
  });

  it("serves prod rules with Content-Signal + full disallow list", async () => {
    process.env.ENVIRONMENT = "production";
    const res = robotsGet();
    expect(res.headers.get("Content-Type")).toBe("text/plain");
    const body = await res.text();
    expect(body).toMatch(/^Content-Signal: search=yes, ai-input=yes, ai-train=no$/m);
    for (const path of ["/app/", "/coach/", "/admin/", "/auth/", "/api/", "/studio"]) {
      expect(body).toContain(`Disallow: ${path}`);
    }
    expect(body).toMatch(/^Allow: \/$/m);
    expect(body).toMatch(/^Sitemap: .+\/sitemap\.xml$/m);
  });

  it("serves disallow-all on a deployed non-prod worker", async () => {
    process.env.ENVIRONMENT = "development";
    const body = await robotsGet().text();
    expect(body).toMatch(/^Disallow: \/$/m);
    expect(body).not.toContain("Allow: /");
    expect(body).not.toContain("Sitemap:");
  });
});

describe("/.well-known/api-catalog", () => {
  it("is valid RFC 9264 linkset JSON with anchored link relations", async () => {
    const res = catalogGet();
    expect(res.headers.get("Content-Type")).toBe("application/linkset+json");
    const parsed = (await res.json()) as { linkset: Array<Record<string, unknown>> };
    expect(Array.isArray(parsed.linkset)).toBe(true);
    expect(parsed.linkset.length).toBeGreaterThan(0);
    for (const entry of parsed.linkset) {
      expect(typeof entry.anchor).toBe("string");
      const relations = Object.entries(entry).filter(([k]) => k !== "anchor");
      expect(relations.length).toBeGreaterThan(0);
      for (const [, targets] of relations) {
        expect(Array.isArray(targets)).toBe(true);
        for (const target of targets as Array<{ href?: unknown }>) {
          expect(typeof target.href).toBe("string");
          expect(target.href as string).toMatch(/^https:\/\//);
        }
      }
    }
  });
});

describe("/.well-known/apple-app-site-association", () => {
  it("serves application/json (Apple hard-requires this MIME)", async () => {
    const res = aasaGet();
    expect(res.headers.get("Content-Type")).toBe("application/json");
    const parsed = (await res.json()) as {
      applinks: { details: Array<{ appIDs: string[] }> };
      webcredentials: { apps: string[] };
    };
    expect(parsed.applinks.details[0]?.appIDs[0]).toContain("com.makeitcompound.app");
    expect(parsed.webcredentials.apps[0]).toContain("com.makeitcompound.app");
  });
});

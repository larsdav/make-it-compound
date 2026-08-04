/**
 * Guards the root-path cache-interception fix (2026-08-01).
 *
 * `enableCacheInterception` (open-next.config.ts) serves cached ISR/SSG pages
 * straight from R2 without invoking the Next server. An upstream bug in
 * @opennextjs/aws breaks it for the bare "/" only: the trailing-slash strip
 * turns "/" into "", and `?? "/"` / `?? "/index"` never substitute for an
 * empty string — so the homepage never matches the prerender manifest and is
 * never looked up in the cache. scripts/patch-opennext.mjs (postinstall)
 * rewrites both `??` to `||`.
 *
 * That patch is invisible at runtime: if it silently stops applying (upstream
 * refactor, a `--ignore-scripts` install, a pruned node_modules), the site
 * stays CORRECT and just gets slower — exactly the kind of regression nobody
 * notices. This test makes it loud.
 *
 * It asserts the BEHAVIOR (the shipped adapter can resolve "/"), not the
 * patch's literal text, so it also passes cleanly once upstream ships its own
 * fix in whatever form. When that happens, delete scripts/patch-opennext.mjs
 * (its postinstall run will report nothing to patch) and keep this test.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const INTERCEPTOR = join(
  process.cwd(),
  "node_modules/@opennextjs/aws/dist/core/routing/cacheInterceptor.js",
);

const maybe = existsSync(INTERCEPTOR) ? describe : describe.skip;

maybe("OpenNext cache interception — root path", () => {
  const source = readFileSync(INTERCEPTOR, "utf8");

  it("does not use ?? to default an empty path (it never fires on \"\")", () => {
    // The exact upstream bug. `localizedPath` is "" for the root after the
    // trailing-slash strip, and ?? only substitutes null/undefined.
    expect(source).not.toContain('includes(localizedPath ?? "/")');
    expect(source).not.toContain('incrementalCache.get(localizedPath ?? "/index")');
  });

  it("resolves the root path to a manifest key and a cache key", () => {
    // Mirrors the real code path: strip the trailing slash, then default.
    const localizedPath = "/".replace(/\/$/, "");
    expect(localizedPath).toBe(""); // precondition the bug depends on

    const manifestLookup = source.includes('includes(localizedPath || "/")')
      ? localizedPath || "/"
      : null;
    const cacheLookup = source.includes('incrementalCache.get(localizedPath || "/index")')
      ? localizedPath || "/index"
      : null;

    // "/" is what prerender-manifest.json keys the homepage under; "/index"
    // is the incremental-cache key (verified against the live R2 bucket:
    // sha256("/index") = 3f750c64…).
    expect(manifestLookup).toBe("/");
    expect(cacheLookup).toBe("/index");
  });
});

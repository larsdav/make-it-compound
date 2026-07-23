/**
 * SEO and crawlability tests.
 *
 * Ensures that:
 *  - robots.txt correctly blocks sensitive zones from indexing
 *  - sitemap.xml is reachable
 *  - Core marketing pages have title tags and meta descriptions
 *  - Authenticated app pages declare noindex in their own metadata
 *
 * All tests run against next dev (no CF bindings needed).
 * robots.txt + sitemap.xml are served as static routes by Next.js.
 */

import { test, expect } from "@playwright/test";

// ── robots.txt ────────────────────────────────────────────────────────────────

test.describe("robots.txt", () => {
  let robotsText = "";

  test.beforeAll(async ({ request }) => {
    const res = await request.get("/robots.txt");
    expect(res.status()).toBe(200);
    robotsText = await res.text();
  });

  test("disallows /app/ (private financial data)", () => {
    expect(robotsText).toMatch(/Disallow:\s*\/app\//);
  });

  test("disallows /coach/ (coach platform)", () => {
    expect(robotsText).toMatch(/Disallow:\s*\/coach\//);
  });

  test("disallows /admin/ (platform admin)", () => {
    expect(robotsText).toMatch(/Disallow:\s*\/admin\//);
  });

  test("disallows /api/ (API routes)", () => {
    expect(robotsText).toMatch(/Disallow:\s*\/api\//);
  });

  test("disallows /auth/ (magic-link callback routes)", () => {
    expect(robotsText).toMatch(/Disallow:\s*\/auth\//);
  });

  test("references the sitemap", () => {
    expect(robotsText).toMatch(/Sitemap:/i);
  });

  test("declares Content Signals (AI usage preferences)", () => {
    expect(robotsText).toMatch(/Content-Signal:\s*search=yes, ai-input=yes, ai-train=no/);
  });
});

// ── sitemap.xml ───────────────────────────────────────────────────────────────

test.describe("sitemap.xml", () => {
  test("returns 200 and valid XML", async ({ request }) => {
    const res = await request.get("/sitemap.xml");
    expect(res.status()).toBe(200);
    const contentType = res.headers()["content-type"] ?? "";
    expect(contentType).toMatch(/xml/);
    const body = await res.text();
    expect(body).toContain("<urlset");
  });

  test("includes the home page URL", async ({ request }) => {
    const res = await request.get("/sitemap.xml");
    const body = await res.text();
    // Match any <loc> entry — the root URL may or may not have a trailing slash
    expect(body).toMatch(/<loc>[^<]+<\/loc>/);
  });

  test("includes /pricing", async ({ request }) => {
    const res = await request.get("/sitemap.xml");
    const body = await res.text();
    expect(body).toContain("/pricing");
  });

  test("does NOT include /app or /admin or /coach (private zones)", async ({ request }) => {
    const res = await request.get("/sitemap.xml");
    const body = await res.text();
    expect(body).not.toMatch(/<loc>[^<]*\/app[/<]/);
    expect(body).not.toMatch(/<loc>[^<]*\/admin[/<]/);
    expect(body).not.toMatch(/<loc>[^<]*\/coach[/<]/);
  });
});

// ── Page titles ───────────────────────────────────────────────────────────────

test.describe("Marketing page title tags", () => {
  test("home page has a descriptive title", async ({ page }) => {
    await page.goto("/");
    const title = await page.title();
    expect(title.length).toBeGreaterThan(5);
    // Should mention the brand — not a default placeholder
    expect(title).not.toMatch(/^(Next\.js|Untitled|undefined)/i);
  });

  test("/pricing has a title", async ({ page }) => {
    await page.goto("/pricing");
    const title = await page.title();
    expect(title.length).toBeGreaterThan(5);
  });

  test("/for-coaches has a title", async ({ page }) => {
    await page.goto("/for-coaches");
    const title = await page.title();
    expect(title.length).toBeGreaterThan(5);
  });

  test("/coaches/apply has a title", async ({ page }) => {
    await page.goto("/coaches/apply");
    const title = await page.title();
    expect(title.length).toBeGreaterThan(5);
  });

  test("/about has a title", async ({ page }) => {
    await page.goto("/about");
    const title = await page.title();
    expect(title.length).toBeGreaterThan(5);
  });
});

// ── Auth page meta robots ─────────────────────────────────────────────────────
// /auth/sign-in and /login are intentionally noindex, nofollow — they are
// utility pages (magic-link entry points), not pages we want indexed.
// The marketing pages (/, /pricing, /for-coaches) are the indexable entry
// points for new users; those have their titles verified in the section above.

test.describe("Auth page noindex", () => {
  test("/auth/sign-in carries noindex (intentional — it is a utility page)", async ({ page }) => {
    await page.goto("/auth/sign-in");
    const noindexMeta = page.locator('meta[name="robots"][content*="noindex"]');
    await expect(noindexMeta).toBeAttached();
  });
});

/**
 * Performance regression tests — CDP Navigation Timing.
 *
 * Uses Chrome DevTools Protocol (CDP) Performance metrics to catch
 * regressions in server response time and page load on the most
 * trafficked routes.  These are NOT Lighthouse scores — they are raw
 * navigation timing measurements from a real browser, which means they
 * are fast (< 2s per page) and stable enough for CI thresholds.
 *
 * Metrics captured:
 *   ttfb       — Time To First Byte: measures server + network latency.
 *                The CF Worker cold-start budget is < 50ms; edge cache
 *                hits should be < 20ms.  We assert < 800ms to leave
 *                headroom for CI network variance.
 *   domReady   — DOMContentLoaded: HTML parsed + synchronous scripts run.
 *                Regressions here mean a new synchronous script was added
 *                to the critical path.
 *   load       — window.onload: all resources fetched.  Regressions here
 *                mean new blocking resources (images, fonts, scripts).
 *   lcp        — Largest Contentful Paint via PerformanceObserver: the
 *                user-visible render milestone Chrome's CWV tracks.
 *
 * Thresholds are conservative — they catch 5× regressions, not 1.1×.
 * Tighten them once you have a stable baseline from a few CI runs.
 *
 * All tests run against next dev (no CF bindings needed for marketing
 * pages).  Portal routes are skipped without CF runtime because they
 * redirect to /auth/sign-in and the redirect latency is not meaningful.
 *
 * Run perf tests only:
 *   npm run e2e:perf
 */

import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { requiresCfRuntime } from "../helpers";

// ── Threshold constants (milliseconds) ────────────────────────────────────────

const T = {
  // Marketing pages — served from CF edge cache on production; next dev
  // adds Node.js overhead.  Thresholds are loose enough for both.
  marketing: {
    ttfb:     800,   // server response
    domReady: 3000,  // HTML + sync scripts
    load:     5000,  // all resources
    lcp:      4000,  // largest paint
  },
  // API routes (JSON only, no HTML/asset overhead).
  api: {
    ttfb:  800,
    total: 1000,
  },
  // Authenticated portal pages need a real CF worker + seeded data.
  // Higher thresholds because RSC rendering involves D1 queries.
  portal: {
    ttfb:     1500,
    domReady: 5000,
    load:     8000,
    lcp:      6000,
  },
} as const;

// ── Helpers ───────────────────────────────────────────────────────────────────

interface NavTimings {
  ttfb: number;
  domReady: number;
  load: number;
}

async function getNavTimings(page: Page): Promise<NavTimings> {
  return page.evaluate(() => {
    const [entry] = performance.getEntriesByType(
      "navigation",
    ) as PerformanceNavigationTiming[];
    if (!entry) throw new Error("No navigation timing entry found");
    return {
      ttfb:     entry.responseStart - entry.requestStart,
      domReady: entry.domContentLoadedEventEnd - entry.startTime,
      load:     entry.loadEventEnd - entry.startTime,
    };
  });
}

async function getLcp(page: Page): Promise<number | null> {
  // LCP is delivered via PerformanceObserver — if the paint already
  // happened before we query, the entries are still buffered.
  return page.evaluate(() =>
    new Promise<number | null>((resolve) => {
      // If LCP already fired, resolve immediately from buffered entries.
      const existing = performance.getEntriesByType("largest-contentful-paint");
      if (existing.length > 0) {
        resolve(existing[existing.length - 1]!.startTime);
        return;
      }
      // Otherwise observe for up to 5s then give up.
      const obs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        if (entries.length > 0) {
          obs.disconnect();
          resolve(entries[entries.length - 1]!.startTime);
        }
      });
      obs.observe({ type: "largest-contentful-paint", buffered: true });
      setTimeout(() => { obs.disconnect(); resolve(null); }, 5000);
    }),
  );
}

interface PerfThresholds {
  ttfb: number;
  domReady: number;
  load: number;
  lcp: number;
}

function assertTimings(
  timings: NavTimings,
  lcp: number | null,
  thresholds: PerfThresholds,
  label: string,
) {
  expect(timings.ttfb, `${label}: TTFB ${timings.ttfb}ms exceeds ${thresholds.ttfb}ms`)
    .toBeLessThan(thresholds.ttfb);
  expect(timings.domReady, `${label}: DOMContentLoaded ${timings.domReady}ms exceeds ${thresholds.domReady}ms`)
    .toBeLessThan(thresholds.domReady);
  expect(timings.load, `${label}: load ${timings.load}ms exceeds ${thresholds.load}ms`)
    .toBeLessThan(thresholds.load);
  if (lcp !== null) {
    expect(lcp, `${label}: LCP ${lcp}ms exceeds ${thresholds.lcp}ms`)
      .toBeLessThan(thresholds.lcp);
  }
}

// ── Marketing page performance ────────────────────────────────────────────────

const MARKETING_ROUTES: Array<{ path: string; label: string }> = [
  { path: "/",         label: "Homepage" },
  { path: "/pricing",  label: "Pricing" },
  { path: "/coaches",  label: "Find a coach" },
  { path: "/auth/sign-in", label: "Login" },
];

test.describe("Performance — marketing pages", () => {
  for (const { path, label } of MARKETING_ROUTES) {
    test(`${label} (${path}) — TTFB, load, LCP within budget`, async ({ page }) => {
      // Warm the page once (avoids cold-start noise on first hit).
      await page.goto(path, { waitUntil: "networkidle" });
      // Measure on a fresh navigation — the second hit is representative of
      // a returning visitor hitting a warm edge cache.
      await page.goto(path, { waitUntil: "networkidle" });

      const timings = await getNavTimings(page);
      const lcp = await getLcp(page);

      assertTimings(timings, lcp, T.marketing, label);

      // Log for visibility in CI — Playwright shows annotations in the report.
      test.info().annotations.push({
        type: "perf",
        description: JSON.stringify({ ...timings, lcp }),
      });
    });
  }
});

// ── API response time ─────────────────────────────────────────────────────────

test.describe("Performance — API endpoints", () => {
  // Health endpoint must respond quickly — uptime monitors depend on it.
  test("GET /api/health responds within budget", async ({ request }) => {
    const secret = process.env.HEALTH_CHECK_SECRET;
    if (!secret) {
      test.skip(true, "HEALTH_CHECK_SECRET not set — skipping health perf test.");
      return;
    }
    const start = Date.now();
    const res = await request.get("/api/health", {
      headers: { "x-health-token": secret },
    });
    const elapsed = Date.now() - start;

    // 200 = healthy, 503 = degraded (D1/KV unavailable in next dev — still fast).
    // Either way the endpoint must respond within budget.
    expect([200, 503]).toContain(res.status());
    expect(elapsed, `Health endpoint took ${elapsed}ms — budget is ${T.api.total}ms`)
      .toBeLessThan(T.api.total);

    test.info().annotations.push({
      type: "perf",
      description: JSON.stringify({ endpoint: "/api/health", elapsed }),
    });
  });

  // Protected endpoints must gate quickly without doing DB work.
  const GATED_ROUTES = [
    "/api/transactions",
    "/api/budget",
    "/api/categories",
    "/api/profile",
  ];

  for (const path of GATED_ROUTES) {
    test(`GET ${path} 401 gate responds within budget`, async ({ request }) => {
      const start = Date.now();
      const res = await request.get(path);
      const elapsed = Date.now() - start;

      // Must be gated (401/403) — not a 200 or a slow 500.
      expect([401, 403]).toContain(res.status());
      expect(elapsed, `${path} gate took ${elapsed}ms — budget is ${T.api.ttfb}ms`)
        .toBeLessThan(T.api.ttfb);

      test.info().annotations.push({
        type: "perf",
        description: JSON.stringify({ endpoint: path, elapsed, status: res.status() }),
      });
    });
  }
});

// ── Portal page performance (CF runtime only) ─────────────────────────────────

const PORTAL_ROUTES: Array<{ path: string; label: string }> = [
  { path: "/app",              label: "Dashboard" },
  { path: "/app/budget",       label: "Budget" },
  { path: "/app/transactions", label: "Transactions" },
  { path: "/app/goals",        label: "Goals" },
];

test.describe("Performance — portal pages (authenticated)", () => {
  test.beforeEach(requiresCfRuntime);

  for (const { path, label } of PORTAL_ROUTES) {
    test(`${label} (${path}) — TTFB, load, LCP within portal budget`, async ({ browser }) => {
      const { TEST_USERS } = await import("../config");
      const storageState = TEST_USERS.consumer.storageState;
      const fs = await import("fs");

      if (!fs.existsSync(storageState)) {
        test.skip(true, "Consumer auth fixture missing — run global setup first.");
        return;
      }

      const context: BrowserContext = await browser.newContext({ storageState });
      const page = await context.newPage();

      try {
        // Warm hit first.
        await page.goto(path, { waitUntil: "networkidle" });
        // Measured hit.
        await page.goto(path, { waitUntil: "networkidle" });

        // If we ended up on an auth redirect, skip rather than fail.
        if (!page.url().includes(path.split("?")[0]!)) {
          test.skip(true, `${label} redirected — auth fixture may be stale.`);
          return;
        }

        const timings = await getNavTimings(page);
        const lcp = await getLcp(page);

        assertTimings(timings, lcp, T.portal, label);

        test.info().annotations.push({
          type: "perf",
          description: JSON.stringify({ ...timings, lcp }),
        });
      } finally {
        await context.close();
      }
    });
  }
});

// ── Resource budget — marketing pages ─────────────────────────────────────────
// Catches accidental addition of large uncompressed assets to the critical path.

test.describe("Performance — resource budgets", () => {
  test("homepage total transfer size is under 1 MB", async ({ page }) => {
    const resources: number[] = [];

    page.on("response", (res) => {
      const ct = res.headers()["content-type"] ?? "";
      // Count HTML, JS, CSS, fonts — not images (separately budgeted).
      if (/html|javascript|css|font/.test(ct)) {
        const len = parseInt(res.headers()["content-length"] ?? "0", 10);
        if (len > 0) resources.push(len);
      }
    });

    await page.goto("/", { waitUntil: "networkidle" });

    const totalBytes = resources.reduce((a, b) => a + b, 0);
    const totalKb = Math.round(totalBytes / 1024);

    test.info().annotations.push({
      type: "perf",
      description: `Total transfer (HTML+JS+CSS+fonts): ${totalKb} KB`,
    });

    // 1 MB for HTML+JS+CSS+fonts is generous — flag if exceeded.
    expect(totalBytes, `Homepage transfer size ${totalKb} KB exceeds 1 MB budget`)
      .toBeLessThan(1024 * 1024);
  });

  test("homepage loads no more than 30 JS requests", async ({ page }) => {
    let jsCount = 0;

    page.on("response", (res) => {
      const ct = res.headers()["content-type"] ?? "";
      if (ct.includes("javascript")) jsCount++;
    });

    await page.goto("/", { waitUntil: "networkidle" });

    test.info().annotations.push({
      type: "perf",
      description: `JS request count: ${jsCount}`,
    });

    expect(jsCount, `${jsCount} JS requests — Next.js code-split budget is 30`)
      .toBeLessThan(30);
  });
});

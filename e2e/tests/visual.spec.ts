/**
 * Visual regression tests.
 *
 * Uses Playwright's built-in `toHaveScreenshot()` to catch unintended layout
 * or style changes on the pages users see first.  Baseline snapshots live in
 * e2e/tests/__snapshots__/ and are committed to the repo.  Update them with:
 *
 *   npx playwright test visual --update-snapshots
 *   # or the npm alias:
 *   npm run e2e:update-snapshots
 *
 * Page selection rationale — we test 6 "golden" pages only:
 *
 *   Marketing (run against next dev, no CF bindings needed):
 *     /               — hero section; any headline/CTA change is intentional
 *     /pricing        — plan cards + prices; accidental change is costly
 *     /login          — brand face of the auth flow
 *
 *   Portal (requires CF runtime — full session + D1 data):
 *     /app            — dashboard hero; high user exposure
 *     /app/budget     — densest data table; layout-shift prone
 *     /app/settings   — form-heavy; catches input/label regressions
 *
 * Intentionally excluded: blog, docs, calculators — CMS-driven content
 * changes constantly and would produce constant false-positive diffs.
 *
 * Snapshot options:
 *   maxDiffPixels  — absolute pixel budget (not a %).  Set per-test to
 *                    account for pages with subtle animations or dynamic
 *                    content (timestamps, avatars).
 *   animations     — "disabled" so CSS transitions don't mid-frame.
 *   mask           — array of locators whose content is replaced with a
 *                    solid colour before diffing (e.g. real dollar amounts,
 *                    dates, user avatars that differ per test run).
 */

import { test, expect, type Page } from "@playwright/test";
import { requiresCfRuntime, cfRuntime } from "../helpers";

// Shared viewport: design system is built mobile-first with a 1280px desktop
// breakpoint.  We test desktop only — mobile is a separate project config.
const VIEWPORT = { width: 1280, height: 800 };

// Pixel budget for pages with no dynamic content.
const STATIC_MAX_DIFF = 50;
// Budget for portal pages that may have timestamps / amounts.
const DYNAMIC_MAX_DIFF = 200;

async function stabilise(page: Page) {
  // Wait for fonts + images to finish loading and animations to complete.
  await page.waitForLoadState("networkidle");
  // Extra tick so any client-side hydration settles.
  await page.waitForTimeout(300);
}

// ── Marketing pages (next dev is fine) ───────────────────────────────────────

test.describe("Visual — homepage", () => {
  test.use({ viewport: VIEWPORT });

  test("hero section matches snapshot", async ({ page }) => {
    await page.goto("/");
    await stabilise(page);

    // Mask any elements whose text changes (e.g. a/b headlines, live counters).
    const masks = [
      page.locator("[data-testid='hero-cta']"),
    ].filter(Boolean);

    await expect(page).toHaveScreenshot("home-hero.png", {
      maxDiffPixels: STATIC_MAX_DIFF,
      animations: "disabled",
      mask: masks,
      // Clip to the above-the-fold viewport — the full page scroll includes
      // social proof sections that update with real data.
      clip: { x: 0, y: 0, width: 1280, height: 800 },
    });
  });
});

test.describe("Visual — pricing page", () => {
  test.use({ viewport: VIEWPORT });

  test("plan cards match snapshot", async ({ page }) => {
    await page.goto("/pricing");
    await stabilise(page);

    // Mask the "most popular" badge if it shifts between tiers.
    await expect(page).toHaveScreenshot("pricing-cards.png", {
      maxDiffPixels: STATIC_MAX_DIFF,
      animations: "disabled",
    });
  });
});

test.describe("Visual — login page", () => {
  test.use({ viewport: VIEWPORT });

  test("sign-in form matches snapshot", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await stabilise(page);

    await expect(page).toHaveScreenshot("login.png", {
      maxDiffPixels: STATIC_MAX_DIFF,
      animations: "disabled",
    });
  });
});

// ── Portal pages (requires Cloudflare runtime + seeded D1 data) ───────────────

test.describe("Visual — dashboard", () => {
  test.use({ viewport: VIEWPORT });
  test.beforeEach(requiresCfRuntime);

  test("dashboard hero matches snapshot", async ({ page }) => {
    // Use the pre-built consumer auth storage state when available.
    const { TEST_USERS } = await import("../config");
    const storageState = TEST_USERS.consumer.storageState;

    // If the auth fixture doesn't exist, skip — don't fail the run.
    const fs = await import("fs");
    if (!fs.existsSync(storageState)) {
      test.skip(true, "Consumer auth fixture missing — run global setup first.");
      return;
    }

    await page.context().addCookies(
      JSON.parse(fs.readFileSync(storageState, "utf8"))?.cookies ?? [],
    );
    await page.goto("/app");
    await stabilise(page);

    // Mask money amounts and dates — they change with live data.
    const masks = [
      page.locator("[data-testid='net-worth']"),
      page.locator("[data-testid='savings-rate']"),
      page.locator("[data-testid='last-synced']"),
      page.locator("time"),
    ];

    await expect(page).toHaveScreenshot("dashboard.png", {
      maxDiffPixels: DYNAMIC_MAX_DIFF,
      animations: "disabled",
      mask: masks,
    });
  });
});

test.describe("Visual — budget page", () => {
  test.use({ viewport: VIEWPORT });
  test.beforeEach(requiresCfRuntime);

  test("budget table matches snapshot", async ({ page }) => {
    const { TEST_USERS } = await import("../config");
    const storageState = TEST_USERS.consumer.storageState;
    const fs = await import("fs");
    if (!fs.existsSync(storageState)) {
      test.skip(true, "Consumer auth fixture missing — run global setup first.");
      return;
    }

    await page.context().addCookies(
      JSON.parse(fs.readFileSync(storageState, "utf8"))?.cookies ?? [],
    );
    await page.goto("/app/budget");
    await stabilise(page);

    // Mask every currency cell and the month picker — data changes every run.
    const masks = [
      page.locator("[data-testid='budget-amount']"),
      page.locator("[data-testid='budget-spent']"),
      page.locator("[data-testid='month-picker']"),
      page.locator("time"),
    ];

    await expect(page).toHaveScreenshot("budget.png", {
      maxDiffPixels: DYNAMIC_MAX_DIFF,
      animations: "disabled",
      mask: masks,
    });
  });
});

test.describe("Visual — settings page", () => {
  test.use({ viewport: VIEWPORT });
  test.beforeEach(requiresCfRuntime);

  test("settings form matches snapshot", async ({ page }) => {
    const { TEST_USERS } = await import("../config");
    const storageState = TEST_USERS.consumer.storageState;
    const fs = await import("fs");
    if (!fs.existsSync(storageState)) {
      test.skip(true, "Consumer auth fixture missing — run global setup first.");
      return;
    }

    await page.context().addCookies(
      JSON.parse(fs.readFileSync(storageState, "utf8"))?.cookies ?? [],
    );
    await page.goto("/app/settings");
    await stabilise(page);

    // Mask the user's name/email — differs between test runs.
    const masks = [
      page.locator("input[type='email']"),
      page.locator("[data-testid='user-name']"),
    ];

    await expect(page).toHaveScreenshot("settings.png", {
      maxDiffPixels: DYNAMIC_MAX_DIFF,
      animations: "disabled",
      mask: masks,
    });
  });
});

// ── Responsive — mobile viewport on marketing pages ───────────────────────────

test.describe("Visual — mobile homepage", () => {
  test.use({ viewport: { width: 390, height: 844 } }); // iPhone 14

  test("mobile hero matches snapshot", async ({ page }) => {
    await page.goto("/");
    await stabilise(page);

    await expect(page).toHaveScreenshot("home-hero-mobile.png", {
      maxDiffPixels: STATIC_MAX_DIFF,
      animations: "disabled",
      clip: { x: 0, y: 0, width: 390, height: 844 },
    });
  });
});

// ── Dark mode — marketing pages only ─────────────────────────────────────────

test.describe("Visual — dark mode homepage", () => {
  test.use({
    viewport: VIEWPORT,
    colorScheme: "dark",
  });

  test("homepage in dark mode matches snapshot", async ({ page }) => {
    await page.goto("/");
    // Trigger the theme script — it reads localStorage or prefers-color-scheme.
    await page.evaluate(() => {
      localStorage.setItem("mic-theme", "dark");
      document.documentElement.classList.add("dark");
    });
    await stabilise(page);

    await expect(page).toHaveScreenshot("home-dark.png", {
      maxDiffPixels: STATIC_MAX_DIFF,
      animations: "disabled",
      clip: { x: 0, y: 0, width: 1280, height: 800 },
    });
  });
});

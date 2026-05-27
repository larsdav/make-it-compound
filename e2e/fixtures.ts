/**
 * Typed Playwright fixtures for the Make It Compound E2E suite.
 *
 * Usage in a test file:
 *   import { test, expect } from "../fixtures";
 *
 *   test("dashboard loads", async ({ consumerPage }) => {
 *     await consumerPage.goto("/app");
 *     await expect(consumerPage).toHaveURL(/\/app/);
 *   });
 *
 * Each fixture opens a browser context pre-loaded with the appropriate
 * Supabase session cookies (written by global-setup.ts).  The underlying
 * storage state files must exist in e2e/.auth/ before tests run.
 */

import { test as base, type Page } from "@playwright/test";
import fs from "fs";
import { TEST_USERS } from "./config";

function storageStateOrSkip(role: keyof typeof TEST_USERS): string | undefined {
  const file = TEST_USERS[role].storageState;
  if (!fs.existsSync(file)) {
    return undefined;
  }
  return file;
}

type Fixtures = {
  /** Authenticated as an active consumer subscriber. */
  consumerPage: Page;
  /** Authenticated as an approved coach with active coach subscription. */
  coachPage: Page;
  /** Authenticated but subscription is cancelled / absent. */
  cancelledPage: Page;
};

export const test = base.extend<Fixtures>({
  consumerPage: async ({ browser }, use) => {
    const storageState = storageStateOrSkip("consumer");
    if (!storageState) {
      console.warn("[fixture] consumer.json missing — run global setup first.");
    }
    const context = await browser.newContext({ storageState });
    const page = await context.newPage();
    await use(page);
    await context.close();
  },

  coachPage: async ({ browser }, use) => {
    const storageState = storageStateOrSkip("coach");
    if (!storageState) {
      console.warn("[fixture] coach.json missing — run global setup first.");
    }
    const context = await browser.newContext({ storageState });
    const page = await context.newPage();
    await use(page);
    await context.close();
  },

  cancelledPage: async ({ browser }, use) => {
    const storageState = storageStateOrSkip("cancelled");
    if (!storageState) {
      console.warn("[fixture] cancelled.json missing — run global setup first.");
    }
    const context = await browser.newContext({ storageState });
    const page = await context.newPage();
    await use(page);
    await context.close();
  },
});

export { expect } from "@playwright/test";

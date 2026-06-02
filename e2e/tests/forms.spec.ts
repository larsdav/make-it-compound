/**
 * Form interaction tests for public-facing forms.
 *
 * Tests validation presence, field discovery, and basic accessibility.
 * Avoids full submission flows (those depend on Supabase + Turnstile).
 * No auth or CF bindings required — all tests run against next dev.
 */

import { test, expect } from "@playwright/test";

test.describe("Coach application form (/coaches/apply)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/coaches/apply");
    await expect(page.locator("form")).toBeVisible();
  });

  test("has a name field and an email field", async ({ page }) => {
    await expect(page.locator("input[type=email]")).toBeVisible();
    // Accept text input or a field labelled 'name'
    const nameField = page.locator(
      "input[name*=name i], input[placeholder*=name i], input[autocomplete*=name i]"
    );
    expect(await nameField.count()).toBeGreaterThan(0);
  });

  test("email input rejects invalid email via browser validation", async ({ page }) => {
    const emailInput = page.locator("input[type=email]");
    await emailInput.fill("not-valid");
    // Trigger browser validation by blurring
    await page.keyboard.press("Tab");
    const isInvalid = await emailInput.evaluate(
      (el) => !(el as HTMLInputElement).validity.valid
    );
    expect(isInvalid).toBe(true);
  });

  test("email input accepts a valid email address", async ({ page }) => {
    const emailInput = page.locator("input[type=email]");
    await emailInput.fill("coach@example.com");
    const isValid = await emailInput.evaluate(
      (el) => (el as HTMLInputElement).validity.valid
    );
    expect(isValid).toBe(true);
  });

  test("all visible inputs have an accessible label (explicit or implicit)", async ({ page }) => {
    const inputs = page.locator("input:visible, textarea:visible, select:visible");
    const count = await inputs.count();
    for (let i = 0; i < count; i++) {
      const input = inputs.nth(i);
      const id = await input.getAttribute("id");
      const ariaLabel = await input.getAttribute("aria-label");
      const ariaLabelledBy = await input.getAttribute("aria-labelledby");
      const type = await input.getAttribute("type");

      // Skip hidden inputs (checkboxes styled with opacity:0 etc.)
      if (type === "hidden") continue;

      // Explicit label[for=id]
      const explicitLabel = id
        ? await page.locator(`label[for="${id}"]`).count() > 0
        : false;

      // Implicit: input is a descendant of a <label>
      const implicitLabel = await input.evaluate((el) => {
        let node: HTMLElement | null = el as HTMLElement;
        while (node) {
          if (node.tagName === "LABEL") return true;
          node = node.parentElement;
        }
        return false;
      });

      expect(
        explicitLabel || implicitLabel || ariaLabel || ariaLabelledBy,
        `Input at index ${i} (type=${type}) has no accessible label`
      ).toBeTruthy();
    }
  });

  test("submit button is present and has a descriptive label", async ({ page }) => {
    const btn = page.getByRole("button", { name: /sign up|apply|submit|join|create|account/i });
    await expect(btn.first()).toBeVisible();
  });
});

test.describe("Sign-in form (/auth/sign-in)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/auth/sign-in");
  });

  test("email input and submit button are present", async ({ page }) => {
    await expect(page.locator("input[type=email]")).toBeVisible();
    await expect(page.getByRole("button", { name: /send|sign in|magic/i })).toBeVisible();
  });

  test("email field accepts typed input", async ({ page }) => {
    const emailInput = page.locator("input[type=email]");
    await emailInput.fill("playwright-test@example.com");
    await expect(emailInput).toHaveValue("playwright-test@example.com");
  });

  test("does not show an error state on load", async ({ page }) => {
    // Page should not immediately show an error without user interaction
    await expect(page.getByText(/something went wrong|failed|error/i)).not.toBeVisible();
  });
});

test.describe("Contact page (/contact)", () => {
  test("loads with visible content", async ({ page }) => {
    await page.goto("/contact");
    await expect(page).not.toHaveURL(/sign-in|500/);
    await expect(page.locator("h1, h2").first()).toBeVisible();
  });
});

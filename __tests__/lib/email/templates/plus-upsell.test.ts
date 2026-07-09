/**
 * Tests for lib/email/templates/plus-upsell.ts — the Base→Plus upsell body
 * must name the user's ACTUAL manual situation per angle ("you're doing this
 * by hand — Plus does it automatically"), carry honest pricing DERIVED from
 * pricing-constants (never a hard-coded dollar string), link the real
 * upgrade surface (/app/settings/billing), and stay safe (HTML-escaped
 * names, null on an unknown angle → the consumer's email_no_body skip path,
 * and NEVER the trademarked "Plan Ahead Method" in consumer copy).
 */

import {
  renderPlusUpsellEmail,
  PLUS_UPSELL_ANGLES,
  PLUS_UPSELL_SUBJECTS,
} from "@/lib/email/templates/plus-upsell";
import {
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
} from "@/app/(main)/_home/pricing-constants";

const INPUT = {
  firstName: "Jane",
  siteUrl:   "https://makeitcompound.com",
};

it.each(PLUS_UPSELL_ANGLES)("angle %s renders its subject and greets by name", (angle) => {
  const r = renderPlusUpsellEmail(angle, INPUT);
  expect(r).not.toBeNull();
  expect(r!.subject).toBe(PLUS_UPSELL_SUBJECTS[angle]);
  expect(r!.bodyHtml).toContain("Hi Jane,");
});

it("investments angle names the manual-holdings situation and what Plus automates", () => {
  const html = renderPlusUpsellEmail("investments", INPUT)!.bodyHtml;
  expect(html).toContain("by hand");
  expect(html).toContain("automatically");
  expect(html.toLowerCase()).toContain("holdings");
  expect(html).toContain("Plaid");
});

it("property angle names the manual-valuation situation and the monthly auto-estimate", () => {
  const html = renderPlusUpsellEmail("property", INPUT)!.bodyHtml;
  expect(html).toContain("by hand");
  expect(html.toLowerCase()).toContain("property");
  expect(html).toContain("re-estimates the value automatically every month");
});

it.each(PLUS_UPSELL_ANGLES)("angle %s carries honest pricing derived from pricing-constants and the real upgrade link", (angle) => {
  const html = renderPlusUpsellEmail(angle, INPUT)!.bodyHtml;
  // Derived from the constants — a repricing updates the email automatically.
  expect(html).toContain(`$${PRICE_PLUS_MONTHLY_USD.toFixed(2)}/month`);
  expect(html).toContain(`$${PRICE_PLUS_ANNUAL_USD}/year`);
  // The tier change happens on the billing settings page (ChangeTierButton).
  expect(html).toContain("https://makeitcompound.com/app/settings/billing");
  // Honesty guard: manual entry stays free — the email says so.
  expect(html).toContain("manual entry stays free");
});

it("NEVER contains the trademarked phrase in any angle (client-copy rule)", () => {
  for (const angle of PLUS_UPSELL_ANGLES) {
    const r = renderPlusUpsellEmail(angle, INPUT)!;
    expect(`${r.subject} ${r.bodyHtml}`.toLowerCase()).not.toContain("plan ahead");
  }
});

it("HTML-escapes a hostile first name", () => {
  const html = renderPlusUpsellEmail("investments", { ...INPUT, firstName: '<img src=x onerror="x">' })!.bodyHtml;
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x");
});

it("returns null for an unknown angle (consumer skips via email_no_body, never throws)", () => {
  expect(renderPlusUpsellEmail("crypto", INPUT)).toBeNull();
  expect(renderPlusUpsellEmail("", INPUT)).toBeNull();
});

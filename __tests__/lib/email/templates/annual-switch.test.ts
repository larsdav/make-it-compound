/**
 * Tests for lib/email/templates/annual-switch.ts — the monthly→annual nudge
 * must derive its savings (12 × monthly − annual) and prices from
 * pricing-constants per TIER (never a hard-coded dollar string, never the
 * wrong tier's math), link the real billing-management surface
 * (/app/settings/billing where ChangePlanButton lives), degrade an unknown
 * tier to the Base copy (deploy-skew rule), and stay safe (HTML-escaped
 * names, no trademarked phrase).
 */

import {
  renderAnnualSwitchEmail,
  annualSwitchSubject,
  ANNUAL_SWITCH_MIN_TENURE_DAYS,
  PRICE_PLUS_ANNUAL_SAVINGS_USD,
} from "@/lib/email/templates/annual-switch";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_USD,
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
} from "@/app/(main)/_home/pricing-constants";

const INPUT = {
  firstName: "Jane",
  siteUrl:   "https://makeitcompound.com",
};

it("base tier derives the Base pair's prices and savings from the constants", () => {
  const r = renderAnnualSwitchEmail({ ...INPUT, tier: "base" });
  expect(r.subject).toBe(annualSwitchSubject("base"));
  expect(r.subject).toContain(`$${PRICE_ANNUAL_SAVINGS_USD}`);
  expect(r.bodyHtml).toContain("Hi Jane,");
  expect(r.bodyHtml).toContain(`$${PRICE_MONTHLY_USD.toFixed(2)}/month`);
  expect(r.bodyHtml).toContain(`$${PRICE_ANNUAL_USD}/year`);
  // The savings figure is 12×monthly − annual, from the shared constant.
  expect(r.bodyHtml).toContain(`$${PRICE_ANNUAL_SAVINGS_USD}`);
  expect(PRICE_ANNUAL_SAVINGS_USD).toBe(Math.round(PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD));
});

it("plus tier derives the Plus pair's prices and savings — never the Base math", () => {
  const r = renderAnnualSwitchEmail({ ...INPUT, tier: "plus" });
  expect(r.bodyHtml).toContain(`$${PRICE_PLUS_MONTHLY_USD.toFixed(2)}/month`);
  expect(r.bodyHtml).toContain(`$${PRICE_PLUS_ANNUAL_USD}/year`);
  expect(r.bodyHtml).toContain(`$${PRICE_PLUS_ANNUAL_SAVINGS_USD}`);
  expect(PRICE_PLUS_ANNUAL_SAVINGS_USD).toBe(
    Math.round(PRICE_PLUS_MONTHLY_USD * 12 - PRICE_PLUS_ANNUAL_USD),
  );
  // Not the Base annual price anywhere in the Plus copy.
  expect(r.bodyHtml).not.toContain(`$${PRICE_ANNUAL_USD}/year`);
});

it("an unknown tier renders the Base copy (deploy-skew rule, never a throw)", () => {
  const r = renderAnnualSwitchEmail({ ...INPUT, tier: "platinum" });
  expect(r.bodyHtml).toContain(`$${PRICE_ANNUAL_USD}/year`);
});

it("links the real billing-management surface", () => {
  const r = renderAnnualSwitchEmail({ ...INPUT, tier: "base" });
  expect(r.bodyHtml).toContain("https://makeitcompound.com/app/settings/billing");
});

it("tenure constant is 90 days and exported for the producer", () => {
  expect(ANNUAL_SWITCH_MIN_TENURE_DAYS).toBe(90);
});

it("promises this is a one-time nudge (matches the once-ever dedup)", () => {
  const r = renderAnnualSwitchEmail({ ...INPUT, tier: "base" });
  expect(r.bodyHtml).toContain("the only time we'll bring it up");
});

it("NEVER contains the trademarked phrase (client-copy rule)", () => {
  for (const tier of ["base", "plus"]) {
    const r = renderAnnualSwitchEmail({ ...INPUT, tier });
    expect(`${r.subject} ${r.bodyHtml}`.toLowerCase()).not.toContain("plan ahead");
  }
});

it("HTML-escapes a hostile first name", () => {
  const html = renderAnnualSwitchEmail({ ...INPUT, firstName: '<img src=x onerror="x">', tier: "base" }).bodyHtml;
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x");
});

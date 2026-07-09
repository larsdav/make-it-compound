/**
 * Tests for lib/email/templates/coach-nurture.ts — the 5 drip bodies must
 * faithfully carry outreach/templates/nurture-sequence.md (subjects verbatim,
 * key copy + links present) and stay safe (HTML-escaped names, null on an
 * out-of-range step so the consumer takes its email_no_body skip path).
 */

import { renderCoachNurtureEmail } from "@/lib/email/templates/coach-nurture";

const INPUT = {
  firstName:   "Jane",
  siteUrl:     "https://makeitcompound.com",
  calendlyUrl: "https://calendly.com/makeitcompound",
};

const SUBJECTS: Record<number, string> = {
  1: "Your Client Onboarding Kit is here",
  2: "What if your clients never paid for budgeting software?",
  3: "The 27 days between sessions",
  4: "Your method, their app",
  5: "Want to see it with your practice's name on it?",
};

it.each([1, 2, 3, 4, 5])("step %i renders the nurture-sequence.md subject and greets by name", (step) => {
  const r = renderCoachNurtureEmail(step, INPUT);
  expect(r).not.toBeNull();
  expect(r!.subject).toBe(SUBJECTS[step]);
  expect(r!.bodyHtml).toContain("Hi Jane,");
  expect(r!.bodyHtml).toContain("— David");
});

it("step 1 links the kit and sets expectations + the unsubscribe promise", () => {
  const html = renderCoachNurtureEmail(1, INPUT)!.bodyHtml;
  expect(html).toContain("https://makeitcompound.com/coaches/toolkit/kit");
  expect(html).toContain("20-question client intake questionnaire");
  expect(html).toContain("Print it, brand it, make it yours. No strings.");
  expect(html).toContain("Unsubscribe below, no hard feelings.");
});

it("step 2 pitches sponsored seats", () => {
  const html = renderCoachNurtureEmail(2, INPUT)!.bodyHtml;
  expect(html).toContain("you sponsor your clients' seats");
  expect(html).toContain("never sees a paywall");
});

it("step 3 covers the between-session view + Pro branding", () => {
  const html = renderCoachNurtureEmail(3, INPUT)!.bodyHtml;
  expect(html).toContain("60–90 minutes a month");
  expect(html).toContain("your branding");
});

it("step 4 lists the four first-class methods + custom", () => {
  const html = renderCoachNurtureEmail(4, INPUT)!.bodyHtml;
  expect(html).toContain("envelope budgeting, zero-based, 50/30/20, and pay-yourself-first");
  expect(html).toContain("custom method");
});

it("step 5 carries the Calendly booking link and the /coaches fallback path", () => {
  const html = renderCoachNurtureEmail(5, INPUT)!.bodyHtml;
  expect(html).toContain("https://calendly.com/makeitcompound");
  expect(html).toContain("https://makeitcompound.com/coaches");
  expect(html).toContain("Starter is $79/mo with 10 sponsored client seats included");
  expect(html).toContain("it's really me");
});

it("HTML-escapes a hostile first name", () => {
  const html = renderCoachNurtureEmail(1, { ...INPUT, firstName: '<img src=x onerror="x">' })!.bodyHtml;
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x");
});

it("returns null for an out-of-range step (consumer skips, never throws)", () => {
  expect(renderCoachNurtureEmail(0, INPUT)).toBeNull();
  expect(renderCoachNurtureEmail(6, INPUT)).toBeNull();
});

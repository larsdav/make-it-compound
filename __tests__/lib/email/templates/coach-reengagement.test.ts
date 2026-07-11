/**
 * Tests for lib/email/templates/coach-reengagement.ts — the 3 drip bodies
 * must faithfully carry outreach/templates/reengagement-sequence.md
 * (subjects verbatim, key copy + links present) and stay safe (HTML-escaped
 * names, null on an out-of-range step so the consumer takes its
 * email_no_body skip path). Naming guardrails: "Make It Compound" is the
 * company, "Compound" the app — the forbidden hybrids never appear.
 */

import { renderCoachReengagementEmail } from "@/lib/email/templates/coach-reengagement";

const INPUT = {
  firstName:   "Jane",
  siteUrl:     "https://makeitcompound.com",
  calendlyUrl: "https://calendly.com/makeitcompound",
};

const SUBJECTS: Record<number, string> = {
  1: "What's blocking you?",
  2: "Three questions coaches ask before picking a plan",
  3: "Closing the loop",
};

it.each([1, 2, 3])("step %i renders the reengagement-sequence.md subject and greets by name", (step) => {
  const r = renderCoachReengagementEmail(step, INPUT);
  expect(r).not.toBeNull();
  expect(r!.subject).toBe(SUBJECTS[step]);
  expect(r!.bodyHtml).toContain("Hi Jane,");
  expect(r!.bodyHtml).toContain("— David");
});

it("step 1 genuinely asks the one blocking question and invites a reply", () => {
  const html = renderCoachReengagementEmail(1, INPUT)!.bodyHtml;
  expect(html).toContain("What's blocking you?");
  expect(html).toContain("hit reply");
  expect(html).toContain("I read and answer every reply myself");
  // Zero hard sell: no CTA button in email 1.
  expect(html).not.toContain("<table");
});

it("step 2 handles the three objections and CTAs to /coaches/demo", () => {
  const html = renderCoachReengagementEmail(2, INPUT)!.bodyHtml;
  expect(html).toContain("$79/mo with 10 sponsored client seats included");
  expect(html).toContain("Client Onboarding Kit");
  expect(html).toContain("connect their bank once");
  expect(html).toContain("https://makeitcompound.com/coaches/demo");
});

it("step 3 closes the loop honestly and carries the Calendly ask + /coaches fallback", () => {
  const html = renderCoachReengagementEmail(3, INPUT)!.bodyHtml;
  expect(html).toContain("last note");
  expect(html).toContain("new product");
  expect(html).toContain("https://calendly.com/makeitcompound");
  expect(html).toContain("https://makeitcompound.com/coaches");
});

it("respects the naming guardrails in every step", () => {
  for (const step of [1, 2, 3]) {
    const html = renderCoachReengagementEmail(step, INPUT)!.bodyHtml;
    expect(html).not.toContain("Make It Compound App");
    expect(html).not.toContain("The Compound App");
    expect(html).not.toContain("MIC Compound");
  }
});

it("HTML-escapes a hostile first name", () => {
  const html = renderCoachReengagementEmail(1, { ...INPUT, firstName: '<img src=x onerror="x">' })!.bodyHtml;
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x");
});

it("returns null for an out-of-range step (consumer skips, never throws)", () => {
  expect(renderCoachReengagementEmail(0, INPUT)).toBeNull();
  expect(renderCoachReengagementEmail(4, INPUT)).toBeNull();
});

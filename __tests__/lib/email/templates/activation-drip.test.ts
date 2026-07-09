/**
 * Tests for lib/email/templates/activation-drip.ts — the day-1/3/7 activation
 * bodies must carry the load-bearing copy (day 1 answers the bank-connection
 * trust hesitation; day 3 describes all four methods in methodology-neutral
 * terms and NEVER the trademarked "Plan Ahead Method"; day 7 is a founder
 * note that pitches nothing) and stay safe (HTML-escaped names, null on an
 * unknown step so the consumer takes its email_no_body skip path).
 */

import {
  renderActivationDripEmail,
  ACTIVATION_STEPS,
  ACTIVATION_STEP_SUBJECTS,
  ACTIVATION_STEP_OFFSET_DAYS,
} from "@/lib/email/templates/activation-drip";

const INPUT = {
  firstName: "Jane",
  siteUrl:   "https://makeitcompound.com",
};

it.each(ACTIVATION_STEPS)("step %s renders its subject and greets by name", (step) => {
  const r = renderActivationDripEmail(step, INPUT);
  expect(r).not.toBeNull();
  expect(r!.subject).toBe(ACTIVATION_STEP_SUBJECTS[step]);
  expect(r!.bodyHtml).toContain("Hi Jane,");
});

it("step offsets are day 1/3/7 in send order", () => {
  expect(ACTIVATION_STEPS.map((s) => ACTIVATION_STEP_OFFSET_DAYS[s])).toEqual([1, 3, 7]);
});

it("day 1 addresses the bank-connection trust hesitation directly and links into the app", () => {
  const html = renderActivationDripEmail("day_1", INPUT)!.bodyHtml;
  expect(html).toContain("read-only");
  expect(html).toContain("Plaid");
  expect(html).toContain("we never see or store them");
  expect(html).toContain("encrypted");
  expect(html).toContain("two minutes");
  expect(html).toContain("https://makeitcompound.com/app");
});

it("day 3 gives one line per method — all four, methodology-neutral — and links into setup", () => {
  const html = renderActivationDripEmail("day_3", INPUT)!.bodyHtml;
  expect(html).toContain("<strong>Envelope</strong>");
  expect(html).toContain("<strong>Zero-based</strong>");
  expect(html).toContain("<strong>50/30/20</strong>");
  expect(html).toContain("<strong>Pay-yourself-first</strong>");
  expect(html).toContain("https://makeitcompound.com/app");
});

it("NEVER contains the trademarked phrase in any step (client-copy rule)", () => {
  for (const step of ACTIVATION_STEPS) {
    const r = renderActivationDripEmail(step, INPUT)!;
    expect(`${r.subject} ${r.bodyHtml}`.toLowerCase()).not.toContain("plan ahead");
  }
});

it("day 7 is a founder note: asks what's in the way, invites a reply, pitches no features", () => {
  const html = renderActivationDripEmail("day_7", INPUT)!.bodyHtml;
  expect(html).toContain("I'm David");
  expect(html).toContain("what got in the way");
  expect(html).toContain("hit reply and tell me");
  expect(html).toContain("— David");
  // Zero features pitched — no CTA button, no app link.
  expect(html).not.toContain("https://makeitcompound.com/app");
  expect(html).not.toContain("<table"); // the btn() helper is table-based
});

it("HTML-escapes a hostile first name", () => {
  const html = renderActivationDripEmail("day_1", { ...INPUT, firstName: '<img src=x onerror="x">' })!.bodyHtml;
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x");
});

it("returns null for an unknown step (consumer skips via email_no_body, never throws)", () => {
  expect(renderActivationDripEmail("day_2", INPUT)).toBeNull();
  expect(renderActivationDripEmail("", INPUT)).toBeNull();
});

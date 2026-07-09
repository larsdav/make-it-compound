/**
 * Tests for lib/email/templates/coach-directory-nudge.ts — the supportive
 * "budgeting alone is the hard way" email. The tone contract is
 * non-negotiable: zero shame, NEVER the user's categories or dollar amounts
 * (the render input can't even carry them), links the real coach-directory
 * surfaces (/app/find-a-coach + the public /coaches), and never the
 * trademarked "Plan Ahead Method".
 */

import {
  renderCoachDirectoryNudgeEmail,
  COACH_DIRECTORY_NUDGE_SUBJECT,
  COACH_DIRECTORY_NUDGE_MONTHS,
  COACH_DIRECTORY_NUDGE_RESEND_DAYS,
} from "@/lib/email/templates/coach-directory-nudge";

const INPUT = {
  firstName: "Jane",
  siteUrl:   "https://makeitcompound.com",
};

it("renders the subject and greets by name", () => {
  const r = renderCoachDirectoryNudgeEmail(INPUT);
  expect(r.subject).toBe(COACH_DIRECTORY_NUDGE_SUBJECT);
  expect(r.bodyHtml).toContain("Hi Jane,");
});

it("carries the supportive framing: normalizes the struggle, offers a human, no pressure", () => {
  const html = renderCoachDirectoryNudgeEmail(INPUT).bodyHtml;
  expect(html).toContain("completely normal");
  expect(html).toContain("budgeting alone is the hard way");
  // The coach-value line: real numbers, consent + read-only + logged.
  expect(html).toContain("real numbers");
  expect(html).toContain("read-only");
  expect(html).toContain("only with your permission");
  expect(html.toLowerCase()).toContain("free intro");
  expect(html).toContain("No judgment");
});

it("NEVER names amounts or categories — no dollar figures, no percentages", () => {
  const r = renderCoachDirectoryNudgeEmail(INPUT);
  const all = `${r.subject} ${r.bodyHtml}`;
  expect(all).not.toMatch(/\$\s?\d/);   // no dollar amounts
  expect(all).not.toMatch(/\d+\s?%/);   // no "you were 30% over"-style figures
  expect(all.toLowerCase()).not.toMatch(/overspent on|over budget on/); // no category call-outs
});

it("carries no shame language", () => {
  const html = renderCoachDirectoryNudgeEmail(INPUT).bodyHtml.toLowerCase();
  for (const word of ["fail", "failure", "should have", "mistake", "bad with money", "problem"]) {
    expect(html).not.toContain(word);
  }
});

it("links the in-app directory as the CTA and the public directory as the secondary link", () => {
  const html = renderCoachDirectoryNudgeEmail(INPUT).bodyHtml;
  expect(html).toContain("https://makeitcompound.com/app/find-a-coach");
  expect(html).toContain("https://makeitcompound.com/coaches");
});

it("exports the producer's cadence constants (3 consecutive months, ~6-month resend window)", () => {
  expect(COACH_DIRECTORY_NUDGE_MONTHS).toBe(3);
  expect(COACH_DIRECTORY_NUDGE_RESEND_DAYS).toBe(183);
});

it("NEVER contains the trademarked phrase (client-copy rule)", () => {
  const r = renderCoachDirectoryNudgeEmail(INPUT);
  expect(`${r.subject} ${r.bodyHtml}`.toLowerCase()).not.toContain("plan ahead");
});

it("HTML-escapes a hostile first name", () => {
  const html = renderCoachDirectoryNudgeEmail({ ...INPUT, firstName: '<img src=x onerror="x">' }).bodyHtml;
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x");
});

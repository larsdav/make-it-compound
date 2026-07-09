/**
 * Tests for lib/email/templates/coach-funnel.ts — the three coach-funnel
 * bodies must carry the load-bearing copy (day 1 names the plan's included
 * sponsored seats + deep-links the invite flow; day 3 pitches the default
 * method to everyone and white-label ONLY to Pro; day 7 is a reply-driven
 * founder note offering a 15-minute walkthrough; recovery derives price +
 * seats from COACH_PLANS rather than hard-coding; seat utilization leads
 * with the unused count) and stay safe (HTML-escaped names, null on an
 * unknown step so the consumer takes its email_no_body skip path). Coach
 * mail MAY mention the trademarked "Plan Ahead Method" but keeps it minimal
 * — exactly one mention, in the day-3 method list.
 */

import {
  renderCoachOnboardingEmail,
  renderCoachPlanRecoveryEmail,
  renderCoachSeatUtilizationEmail,
  coachSeatUtilizationSubject,
  COACH_ONBOARDING_STEPS,
  COACH_ONBOARDING_STEP_SUBJECTS,
  COACH_ONBOARDING_STEP_OFFSET_DAYS,
  COACH_PLAN_RECOVERY_OFFSET_DAYS,
  COACH_PLAN_RECOVERY_SUBJECT,
  COACH_SEAT_UTILIZATION_MIN_UNUSED,
} from "@/lib/email/templates/coach-funnel";
import { COACH_PLAN_BY_KEY } from "@/lib/coach/plans";

const INPUT = {
  firstName: "Jane",
  siteUrl:   "https://makeitcompound.com",
};

describe("coach onboarding drip", () => {
  it.each(COACH_ONBOARDING_STEPS)("step %s renders its subject and greets by name", (step) => {
    const r = renderCoachOnboardingEmail(step, { ...INPUT, plan: "starter" });
    expect(r).not.toBeNull();
    expect(r!.subject).toBe(COACH_ONBOARDING_STEP_SUBJECTS[step]);
    expect(r!.bodyHtml).toContain("Hi Jane,");
  });

  it("step offsets are day 1/3/7 in send order", () => {
    expect(COACH_ONBOARDING_STEPS.map((s) => COACH_ONBOARDING_STEP_OFFSET_DAYS[s])).toEqual([1, 3, 7]);
  });

  it("day 1 names the plan's included sponsored seats and deep-links the invite flow", () => {
    const starter = renderCoachOnboardingEmail("day_1", { ...INPUT, plan: "starter" })!.bodyHtml;
    expect(starter).toContain(`${COACH_PLAN_BY_KEY.starter.includedSponsoredSeats} sponsored client seats`);
    expect(starter).toContain("https://makeitcompound.com/coach/invite");
    expect(starter).toContain("no cost to them");

    const growth = renderCoachOnboardingEmail("day_1", { ...INPUT, plan: "growth" })!.bodyHtml;
    expect(growth).toContain(`${COACH_PLAN_BY_KEY.growth.includedSponsoredSeats} sponsored client seats`);
  });

  it("day 1 renders generic (numberless) seat copy for an unknown plan instead of failing", () => {
    const html = renderCoachOnboardingEmail("day_1", { ...INPUT, plan: "mystery_tier" })!.bodyHtml;
    expect(html).toContain("sponsored client seats");
    expect(html).toContain("https://makeitcompound.com/coach/invite");
  });

  it("day 3 pitches the default method to everyone and links methodology settings", () => {
    const html = renderCoachOnboardingEmail("day_3", { ...INPUT, plan: "starter" })!.bodyHtml;
    expect(html).toContain("default budgeting method");
    expect(html).toContain("https://makeitcompound.com/coach/settings/methodology");
  });

  it("day 3 includes the white-label branding paragraph ONLY on Pro", () => {
    const pro = renderCoachOnboardingEmail("day_3", { ...INPUT, plan: "pro" })!.bodyHtml;
    expect(pro).toContain("white-label");
    expect(pro).toContain("https://makeitcompound.com/coach/settings");

    for (const plan of ["starter", "growth"]) {
      const html = renderCoachOnboardingEmail("day_3", { ...INPUT, plan })!.bodyHtml;
      expect(html).not.toContain("white-label");
    }
  });

  it("day 7 is a reply-driven founder note offering a 15-minute walkthrough (no CTA button)", () => {
    const html = renderCoachOnboardingEmail("day_7", { ...INPUT, plan: "starter" })!.bodyHtml;
    expect(html).toContain("I'm David");
    expect(html).toContain("15-minute walkthrough");
    expect(html).toContain("Hit reply");
    expect(html).toContain("— David");
    // Reply-driven, mirroring the activation day-7 treatment: no button, no links.
    expect(html).not.toContain("<table"); // the btn() helper is table-based
    expect(html).not.toContain("href=");
  });

  it("returns null for an unknown step (consumer skips via email_no_body, never throws)", () => {
    expect(renderCoachOnboardingEmail("day_2", { ...INPUT, plan: "starter" })).toBeNull();
    expect(renderCoachOnboardingEmail("", { ...INPUT, plan: "starter" })).toBeNull();
  });
});

describe("approved-but-never-subscribed recovery", () => {
  const r = renderCoachPlanRecoveryEmail(INPUT);

  it("waits 3 days and uses the pinned subject", () => {
    expect(COACH_PLAN_RECOVERY_OFFSET_DAYS).toBe(3);
    expect(r.subject).toBe(COACH_PLAN_RECOVERY_SUBJECT);
  });

  it("derives Starter price + included seats from COACH_PLANS (never hard-coded)", () => {
    expect(r.bodyHtml).toContain(`$${COACH_PLAN_BY_KEY.starter.priceUsd}/mo`);
    expect(r.bodyHtml).toContain(`${COACH_PLAN_BY_KEY.starter.includedSponsoredSeats} sponsored client seats included`);
  });

  it("links the plan-selection page (/coach/onboarding) and greets by name", () => {
    expect(r.bodyHtml).toContain("https://makeitcompound.com/coach/onboarding");
    expect(r.bodyHtml).toContain("Hi Jane,");
    expect(r.bodyHtml).toContain("your spot is ready");
  });
});

describe("sponsored-seat utilization", () => {
  it("has a send floor of 3 unused seats and a count-first subject", () => {
    expect(COACH_SEAT_UTILIZATION_MIN_UNUSED).toBe(3);
    expect(coachSeatUtilizationSubject(5)).toBe("5 sponsored seats are waiting for your clients");
  });

  it("leads with the unused count, frames each seat as a free client, links the invite flow", () => {
    const r = renderCoachSeatUtilizationEmail({ ...INPUT, unusedSeats: 5, plan: "growth" });
    expect(r.subject).toBe(coachSeatUtilizationSubject(5));
    expect(r.bodyHtml).toContain("<strong>5</strong>");
    expect(r.bodyHtml).toContain(`${COACH_PLAN_BY_KEY.growth.includedSponsoredSeats} sponsored client seats`);
    expect(r.bodyHtml).toContain("free with you");
    expect(r.bodyHtml).toContain("https://makeitcompound.com/coach/invite");
  });

  it("renders generic allotment copy for an unknown plan", () => {
    const r = renderCoachSeatUtilizationEmail({ ...INPUT, unusedSeats: 4, plan: "mystery_tier" });
    expect(r.bodyHtml).toContain("<strong>4</strong>");
    expect(r.bodyHtml).toContain("sponsored client seats");
  });
});

describe("cross-cutting copy rules", () => {
  it("mentions the trademarked phrase minimally — exactly once, in the day-3 method list", () => {
    const all = [
      ...COACH_ONBOARDING_STEPS.map(
        (s) => renderCoachOnboardingEmail(s, { ...INPUT, plan: "pro" })!,
      ),
      renderCoachPlanRecoveryEmail(INPUT),
      renderCoachSeatUtilizationEmail({ ...INPUT, unusedSeats: 3, plan: "pro" }),
    ];
    const joined = all.map((r) => `${r.subject} ${r.bodyHtml}`).join("\n");
    const mentions = joined.toLowerCase().split("plan ahead").length - 1;
    expect(mentions).toBe(1);
    const day3 = renderCoachOnboardingEmail("day_3", { ...INPUT, plan: "pro" })!;
    expect(day3.bodyHtml).toContain("Plan Ahead");
  });

  it("HTML-escapes a hostile first name in every flow", () => {
    const hostile = { firstName: '<img src=x onerror="x">', siteUrl: INPUT.siteUrl };
    const bodies = [
      renderCoachOnboardingEmail("day_1", { ...hostile, plan: "starter" })!.bodyHtml,
      renderCoachPlanRecoveryEmail(hostile).bodyHtml,
      renderCoachSeatUtilizationEmail({ ...hostile, unusedSeats: 3, plan: "starter" }).bodyHtml,
    ];
    for (const html of bodies) {
      expect(html).not.toContain("<img src=x");
      expect(html).toContain("&lt;img src=x");
    }
  });
});

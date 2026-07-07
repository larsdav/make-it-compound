/**
 * Pure-function tests for the subscription gate (no DB / no network).
 *
 * Decision matrix:
 *
 *   subscription.status      gateForApp result            redirect
 *   ─────────────────────    ──────────────────────────   ───────────────────────
 *   trialing                 allow                        —
 *   active                   allow                        —
 *   past_due                 deny + "past_due"            /app/settings/billing
 *   cancelled (period ended) deny + "cancelled"           /app/settings/billing   ← reactivation card
 *   cancelled (period live)  allow                        —                       ← cancel-at-period-end
 *   paused                   deny + "paused"              /pricing
 *   null (no subscription)   deny + "no_subscription"     /app/settings/billing
 */

import { gateForApp, isPathAlwaysAllowed } from "@/schemas/domain/subscription";

describe("gateForApp", () => {
  it("allows trialing and active", () => {
    expect(gateForApp({ status: "trialing" })).toEqual({ allow: true });
    expect(gateForApp({ status: "active" })).toEqual({ allow: true });
  });

  it("redirects past_due to /app/settings/billing", () => {
    const r = gateForApp({ status: "past_due" });
    expect(r.allow).toBe(false);
    if (!r.allow) {
      expect(r.redirectTo).toBe("/app/settings/billing");
      expect(r.reason).toBe("past_due");
    }
  });

  it("redirects cancelled users to /app/reactivate (post-cancellation landing)", () => {
    const r = gateForApp({ status: "cancelled", current_period_ends_at: null });
    expect(r.allow).toBe(false);
    if (!r.allow) {
      expect(r.redirectTo).toBe("/app/reactivate");
      expect(r.reason).toBe("cancelled");
    }
  });

  it("allows cancelled users whose paid period has not yet ended (cancel-at-period-end)", () => {
    const now = new Date("2026-06-04T00:00:00Z");
    const r = gateForApp(
      { status: "cancelled", current_period_ends_at: "2027-06-04T00:00:00Z" },
      { now },
    );
    expect(r).toEqual({ allow: true });
  });

  it("blocks cancelled users once their paid period has passed", () => {
    const now = new Date("2026-06-04T00:00:00Z");
    const r = gateForApp(
      { status: "cancelled", current_period_ends_at: "2026-05-01T00:00:00Z" },
      { now },
    );
    expect(r.allow).toBe(false);
    if (!r.allow) {
      // Gap 5: fully-lapsed users land on the dedicated post-cancellation
      // page (setup-saved messaging + inline checkout), not the billing wall.
      expect(r.redirectTo).toBe("/app/reactivate");
      expect(r.reason).toBe("cancelled");
    }
  });

  it("redirects paused subscribers to /pricing", () => {
    const r = gateForApp({ status: "paused" });
    expect(r.allow).toBe(false);
    if (!r.allow) {
      expect(r.redirectTo).toBe("/pricing");
      expect(r.reason).toBe("paused");
    }
  });

  it("redirects missing subscription to /app/settings/billing (bootstrap missing/failed — billing offers checkout)", () => {
    const r = gateForApp(null);
    expect(r.allow).toBe(false);
    if (!r.allow) {
      expect(r.redirectTo).toBe("/app/settings/billing");
      expect(r.reason).toBe("no_subscription");
    }
  });

  it("blocks trialing users whose trial has lapsed (D1-only trial)", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const r = gateForApp(
      { status: "trialing", trial_ends_at: "2026-05-15T00:00:00Z" },
      { now },
    );
    expect(r.allow).toBe(false);
    if (!r.allow) {
      // Expired-trial users have an existing account — route them to billing
      // (where they can subscribe directly) rather than the public /pricing
      // page, whose CTAs go to /signup and dead-end in a redirect loop.
      expect(r.redirectTo).toBe("/app/settings/billing");
      expect(r.reason).toBe("trial_expired");
    }
  });

  it("allows trialing users whose trial is still in the future", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    expect(
      gateForApp({ status: "trialing", trial_ends_at: "2026-06-10T00:00:00Z" }, { now }),
    ).toEqual({ allow: true });
  });

  it("allows trialing users with no trial_ends_at (treat as open)", () => {
    expect(gateForApp({ status: "trialing", trial_ends_at: null })).toEqual({ allow: true });
  });
});

describe("gateForApp — coach bundling", () => {
  it("allows when consumer is cancelled but coach sub is active", () => {
    const r = gateForApp(
      { status: "cancelled" },
      { coachSubscription: { status: "active" } },
    );
    expect(r).toEqual({ allow: true });
  });

  it("allows when consumer sub is missing but coach sub is trialing", () => {
    const r = gateForApp(null, { coachSubscription: { status: "trialing" } });
    expect(r).toEqual({ allow: true });
  });

  it("allows when consumer is past_due but coach sub is active (coach saves the day)", () => {
    const r = gateForApp(
      { status: "past_due" },
      { coachSubscription: { status: "active" } },
    );
    expect(r).toEqual({ allow: true });
  });

  it("falls through to consumer gate when coach trial has expired", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const r = gateForApp(
      { status: "active" },
      {
        coachSubscription: { status: "trialing", trial_ends_at: "2026-05-15T00:00:00Z" },
        now,
      },
    );
    // Consumer is active, so we still allow.
    expect(r).toEqual({ allow: true });
  });

  it("blocks when coach is past_due AND consumer is cancelled", () => {
    const r = gateForApp(
      { status: "cancelled" },
      { coachSubscription: { status: "past_due" } },
    );
    expect(r.allow).toBe(false);
  });

  it("blocks when coach is cancelled AND consumer trial has expired", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const r = gateForApp(
      { status: "trialing", trial_ends_at: "2026-05-15T00:00:00Z" },
      { coachSubscription: { status: "cancelled" }, now },
    );
    expect(r.allow).toBe(false);
    if (!r.allow) expect(r.reason).toBe("trial_expired");
  });
});

describe("gateForApp — household bundling", () => {
  it("allows a member when the household owner's sub is active", () => {
    const r = gateForApp(null, {
      householdOwnerSubscription: { status: "active" },
      isHouseholdMember: true,
    });
    expect(r).toEqual({ allow: true });
  });

  it("allows a member when the owner is trialing and not expired", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const r = gateForApp(null, {
      householdOwnerSubscription: { status: "trialing", trial_ends_at: "2026-06-10T00:00:00Z" },
      isHouseholdMember: true,
      now,
    });
    expect(r).toEqual({ allow: true });
  });

  it("falls through to the member's own sub when the owner's trial has expired", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    // Owner trial expired, but the member is independently active → allowed.
    const r = gateForApp(
      { status: "active" },
      {
        householdOwnerSubscription: { status: "trialing", trial_ends_at: "2026-05-15T00:00:00Z" },
        isHouseholdMember: true,
        now,
      },
    );
    expect(r).toEqual({ allow: true });
  });

  it("keeps a member with their own active sub when the owner cancels (OR semantics)", () => {
    const r = gateForApp(
      { status: "active" },
      { householdOwnerSubscription: { status: "cancelled" }, isHouseholdMember: true },
    );
    expect(r).toEqual({ allow: true });
  });

  it("sends a member with no sub of their own to the coverage-ended page when owner cancels", () => {
    const r = gateForApp(null, {
      householdOwnerSubscription: { status: "cancelled" },
      isHouseholdMember: true,
    });
    expect(r.allow).toBe(false);
    if (!r.allow) {
      expect(r.redirectTo).toBe("/app/household-coverage-ended");
      expect(r.reason).toBe("household_coverage_lapsed");
    }
  });

  it("sends a member to the coverage-ended page when the owner is past_due", () => {
    const r = gateForApp(null, {
      householdOwnerSubscription: { status: "past_due" },
      isHouseholdMember: true,
    });
    expect(r.allow).toBe(false);
    if (!r.allow) expect(r.redirectTo).toBe("/app/household-coverage-ended");
  });

  it("sends a member whose own trial expired to coverage-ended when owner lapsed", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const r = gateForApp(
      { status: "trialing", trial_ends_at: "2026-05-15T00:00:00Z" },
      { householdOwnerSubscription: null, isHouseholdMember: true, now },
    );
    expect(r.allow).toBe(false);
    if (!r.allow) {
      expect(r.redirectTo).toBe("/app/household-coverage-ended");
      expect(r.reason).toBe("household_coverage_lapsed");
    }
  });

  it("owners are unaffected — no member flag, gated by their own sub", () => {
    // Owner with a cancelled sub goes to /app/reactivate (Gap 5), not the
    // coverage-ended page. Middleware never sets isHouseholdMember for owners.
    const r = gateForApp({ status: "cancelled" }, {});
    expect(r.allow).toBe(false);
    if (!r.allow) expect(r.redirectTo).toBe("/app/reactivate");
  });

  it("coverage-ended page is always reachable while gated", () => {
    expect(isPathAlwaysAllowed("/app/household-coverage-ended")).toBe(true);
  });

  it("reactivate page is always reachable while gated", () => {
    expect(isPathAlwaysAllowed("/app/reactivate")).toBe(true);
  });
});

describe("isPathAlwaysAllowed", () => {
  it("lets past_due users reach the billing page", () => {
    expect(isPathAlwaysAllowed("/app/settings/billing")).toBe(true);
  });

  it("onboarding is NOT always-allowed (2026-06-24, kept under the card-free local trial)", () => {
    // A GATED user (expired trial / missing row) is routed to billing before
    // the wizard, so the sub gate runs on /app/onboarding too — it's not
    // always-allowed. A brand-new user passes the gate (bootstrap creates
    // their trialing row), so the normal signup flow is unaffected.
    expect(isPathAlwaysAllowed("/app/onboarding")).toBe(false);
    expect(isPathAlwaysAllowed("/app/onboarding/step-2")).toBe(false);
  });

  it("blocks regular portal routes", () => {
    expect(isPathAlwaysAllowed("/app")).toBe(false);
    expect(isPathAlwaysAllowed("/app/transactions")).toBe(false);
    expect(isPathAlwaysAllowed("/app/settings")).toBe(false);
    // Note: /app/settings/billing is allowed, but /app/settings itself is not —
    // a past_due user can reach billing directly but other settings pages
    // are gated.
  });

  it("substring traps — must be exact or prefix-with-slash", () => {
    // /app/onboarding-wizard shouldn't match the /app/onboarding allow rule.
    expect(isPathAlwaysAllowed("/app/onboarding-wizard")).toBe(false);
    expect(isPathAlwaysAllowed("/app/settings/billings")).toBe(false);
  });
});

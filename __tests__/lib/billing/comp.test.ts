/**
 * Comp (complimentary) subscription grants — migration 0148 +
 * lib/billing/comp.ts.
 *
 * Real-SQL tests (TEST-1 harness): grantComp/revokeComp run against the
 * actual migrated schema, so this also proves migration 0148 applies and
 * that every column the helper writes really exists. A canned-row mock
 * couldn't catch either.
 *
 * The invariants worth pinning:
 *   • A comp row is indistinguishable to the GATE (active/legacy_free/plus)
 *     but distinguishable to REPORTING (comp_reason IS NOT NULL).
 *   • Taking over an expired trial clears every stamp that would otherwise
 *     strand the user — chiefly entitlement_lost_at, which the daily reaper
 *     uses to revoke Plaid items.
 *   • Neither helper can ever touch a real paying subscription.
 */

import { applyAllMigrations } from "../../harness/migration-runner";
import type { D1DatabaseLike } from "../../harness/sqlite-d1-adapter";
import type { D1Database } from "@cloudflare/workers-types";
import { grantComp, revokeComp, isCompRow, getCompGrant, COMP_ERROR_CODES } from "@/lib/billing/comp";
import { gateForApp } from "@/schemas/domain/subscription";

const core: D1DatabaseLike = applyAllMigrations().dbs["compound-core"]!;
const env = { DB_CORE: core as unknown as D1Database };

const ADMIN = "admin-user-id";

interface SubRow {
  plan: string;
  plan_tier: string;
  status: "trialing" | "active" | "past_due" | "cancelled" | "paused";
  trial_ends_at: string | null;
  cancelled_at: string | null;
  entitlement_lost_at: string | null;
  cancel_at_period_end: number;
  billing_customer_ref: string | null;
  billing_subscription_ref: string | null;
  comp_reason: string | null;
  comp_granted_by: string | null;
  comp_granted_at: string | null;
}

async function seedProfile(id: string) {
  await core.prepare("INSERT INTO profiles (id, email) VALUES (?, ?)").bind(id, `${id}@example.com`).run();
}

async function readSub(userId: string): Promise<SubRow | null> {
  return core
    .prepare(
      `SELECT plan, plan_tier, status, trial_ends_at, cancelled_at, entitlement_lost_at,
              cancel_at_period_end, billing_customer_ref, billing_subscription_ref,
              comp_reason, comp_granted_by, comp_granted_at
       FROM subscriptions WHERE user_id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<SubRow>();
}

describe("migration 0148", () => {
  it("adds the three comp columns to subscriptions", async () => {
    const cols = await core.prepare("PRAGMA table_info(subscriptions)").all<{ name: string }>();
    const names = (cols.results ?? []).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["comp_reason", "comp_granted_by", "comp_granted_at"]));
  });
});

describe("grantComp", () => {
  it("creates a full-access Plus row for a user with no subscription", async () => {
    await seedProfile("u-new");
    const result = await grantComp(env, { userId: "u-new", reason: "Founder household", adminId: ADMIN });
    expect(result).toEqual({ ok: true });

    const row = await readSub("u-new");
    expect(row).toMatchObject({
      plan:                     "legacy_free",
      plan_tier:                "plus",
      status:                   "active",
      billing_customer_ref:     null,
      billing_subscription_ref: null,
      comp_reason:              "Founder household",
      comp_granted_by:          ADMIN,
    });
    expect(row?.comp_granted_at).toBeTruthy();
  });

  it("passes the app gate and reads as Plus", async () => {
    await seedProfile("u-gate");
    await grantComp(env, { userId: "u-gate", reason: "test", adminId: ADMIN });
    const row = await readSub("u-gate");

    expect(gateForApp(row!).allow).toBe(true);
    // isGrantingPlus's exact predicate (lib/billing/tier.ts).
    expect(row!.status === "active" && row!.plan_tier === "plus").toBe(true);
  });

  it("clears every stale stamp when taking over an expired cancelled trial", async () => {
    // The real-world shape this replaced: an expired free_trial that the
    // webhook cancelled, carrying entitlement_lost_at (which the daily
    // reaper reads to revoke the user's Plaid items).
    await seedProfile("u-expired");
    await core
      .prepare(
        `INSERT INTO subscriptions
           (id, user_id, plan, status, trial_ends_at, cancelled_at, entitlement_lost_at, cancel_at_period_end)
         VALUES ('s-expired', 'u-expired', 'free_trial', 'cancelled', '2026-07-21T00:00:00Z',
                 '2026-07-21T00:00:00Z', '2026-07-21T00:00:00Z', 1)`,
      )
      .run();

    expect(await grantComp(env, { userId: "u-expired", reason: "comped", adminId: ADMIN })).toEqual({ ok: true });

    const row = await readSub("u-expired");
    expect(row).toMatchObject({
      status:               "active",
      plan:                 "legacy_free",
      plan_tier:            "plus",
      trial_ends_at:        null,
      cancelled_at:         null,
      entitlement_lost_at:  null,
      cancel_at_period_end: 0,
    });
    expect(gateForApp(row!).allow).toBe(true);
  });

  it("refuses a user with a live Paddle subscription", async () => {
    await seedProfile("u-paying");
    await core
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan, status, billing_subscription_ref)
         VALUES ('s-paying', 'u-paying', 'monthly', 'active', 'sub_live_123')`,
      )
      .run();

    const result = await grantComp(env, { userId: "u-paying", reason: "oops", adminId: ADMIN });
    expect(result).toMatchObject({ ok: false, code: COMP_ERROR_CODES.hasPaidSubscription });

    // The paying row is untouched.
    const row = await readSub("u-paying");
    expect(row).toMatchObject({ plan: "monthly", status: "active", billing_subscription_ref: "sub_live_123" });
    expect(row?.comp_reason).toBeNull();
  });

  it("takes over a CANCELLED row that still carries stale processor refs", async () => {
    await seedProfile("u-churned");
    await core
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan, status, billing_customer_ref, billing_subscription_ref, entitlement_lost_at)
         VALUES ('s-churned', 'u-churned', 'monthly', 'cancelled', 'ctm_1', 'sub_dead_1', '2026-07-06T00:00:00Z')`,
      )
      .run();

    expect(await grantComp(env, { userId: "u-churned", reason: "winback comp", adminId: ADMIN })).toEqual({ ok: true });

    const row = await readSub("u-churned");
    // Refs cleared — this is what keeps the Paddle webhook from ever
    // correlating (and overwriting) the comp row again.
    expect(row).toMatchObject({
      status:                   "active",
      billing_customer_ref:     null,
      billing_subscription_ref: null,
      entitlement_lost_at:      null,
      comp_reason:              "winback comp",
    });
  });

  it("requires a reason", async () => {
    await seedProfile("u-noreason");
    expect(await grantComp(env, { userId: "u-noreason", reason: "   ", adminId: ADMIN }))
      .toMatchObject({ ok: false, code: COMP_ERROR_CODES.reasonRequired });
    expect(await readSub("u-noreason")).toBeNull();
  });

  it("rejects an unknown user", async () => {
    expect(await grantComp(env, { userId: "u-ghost", reason: "x", adminId: ADMIN }))
      .toMatchObject({ ok: false, code: COMP_ERROR_CODES.noProfile });
  });

  it("is idempotent and preserves the original grant date on re-grant", async () => {
    await seedProfile("u-again");
    await grantComp(env, { userId: "u-again", reason: "first", adminId: ADMIN });
    const first = await readSub("u-again");

    await grantComp(env, { userId: "u-again", reason: "second", adminId: "other-admin" });
    const second = await readSub("u-again");

    expect(second?.comp_reason).toBe("second");
    expect(second?.comp_granted_by).toBe("other-admin");
    expect(second?.comp_granted_at).toBe(first?.comp_granted_at);
  });
});

describe("revokeComp", () => {
  it("cancels the comp and clears the comp columns", async () => {
    await seedProfile("u-revoke");
    await grantComp(env, { userId: "u-revoke", reason: "temp", adminId: ADMIN });

    expect(await revokeComp(env, { userId: "u-revoke", adminId: ADMIN })).toEqual({ ok: true });

    const row = await readSub("u-revoke");
    expect(row).toMatchObject({ status: "cancelled", comp_reason: null, comp_granted_by: null, comp_granted_at: null });
    expect(row?.entitlement_lost_at).toBeTruthy();
    expect(gateForApp(row!).allow).toBe(false);
  });

  it("refuses to touch a real subscription", async () => {
    await seedProfile("u-real");
    await core
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan, status, billing_subscription_ref)
         VALUES ('s-real', 'u-real', 'annual', 'active', 'sub_real_1')`,
      )
      .run();

    expect(await revokeComp(env, { userId: "u-real", adminId: ADMIN }))
      .toMatchObject({ ok: false, code: COMP_ERROR_CODES.notComped });
    expect(await readSub("u-real")).toMatchObject({ status: "active", plan: "annual" });
  });
});

describe("isCompRow / getCompGrant", () => {
  it("keys off comp_reason, never plan === 'legacy_free'", () => {
    expect(isCompRow({ comp_reason: "granted" })).toBe(true);
    expect(isCompRow({ comp_reason: null })).toBe(false);
    expect(isCompRow(null)).toBe(false);
  });

  it("returns null for a non-comped user", async () => {
    await seedProfile("u-plain");
    expect(await getCompGrant(env, "u-plain")).toBeNull();
  });

  it("returns the grant for a comped user", async () => {
    await seedProfile("u-grant");
    await grantComp(env, { userId: "u-grant", reason: "store review", adminId: ADMIN });
    expect(await getCompGrant(env, "u-grant")).toMatchObject({
      userId:    "u-grant",
      reason:    "store review",
      grantedBy: ADMIN,
    });
  });
});

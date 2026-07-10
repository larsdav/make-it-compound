/**
 * ENGAGEMENT_ELIGIBLE_SQL — the shared producer predicate behind all seven
 * engagement crons (daily-safe-to-spend, weekly digest/score, wins, nudge,
 * monthly report, wrapped).
 *
 * 2026-07-10 widening: eligibility mirrors the THREE gateForApp entitlement
 * sources + the two-signal admin. Before this, only an OWN active/trialing
 * sub counted — household-covered partners and coach-sponsored clients were
 * entitled to the app but silently dropped from every engagement cron (no
 * weekly score rows, no digests), the same failure family as the 2026-07-06
 * founder gap.
 *
 * Real-SQL tests (TEST-1 harness): the actual fragment runs against the
 * actual migrated schema — a canned-row mock can't catch a wrong column or
 * a subquery that doesn't join.
 */

import { applyAllMigrations } from "../../../harness/migration-runner";
import type { D1DatabaseLike } from "../../../harness/sqlite-d1-adapter";
import { ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "@/src/workers/cron/fanout-producer";

const ADMIN_EMAIL = "founder@example.com";

// Applied once — pure in-memory DDL (mirrors email-index.test.ts).
const core: D1DatabaseLike = applyAllMigrations().dbs["compound-core"]!;

async function seedProfile(id: string, opts: { email?: string; role?: string; householdId?: string | null } = {}) {
  await core
    .prepare(`INSERT INTO profiles (id, email, role, household_id) VALUES (?, ?, ?, ?)`)
    .bind(id, opts.email ?? `${id}@example.com`, opts.role ?? "customer", opts.householdId ?? null)
    .run();
}

async function seedSub(userId: string, status: string) {
  await core
    .prepare(`INSERT INTO subscriptions (id, user_id, plan, status) VALUES (?, ?, 'monthly', ?)`)
    .bind(`sub-${userId}`, userId, status)
    .run();
}

async function eligibleIds(): Promise<string[]> {
  const { results } = await core
    .prepare(`SELECT p.id FROM profiles p WHERE ${ENGAGEMENT_ELIGIBLE_SQL} ORDER BY p.id`)
    .bind(adminEmailBind({ ADMIN_EMAIL }))
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
}

beforeAll(async () => {
  // Own-sub cases
  await seedProfile("own-active");
  await seedSub("own-active", "active");
  await seedProfile("own-trialing");
  await seedSub("own-trialing", "trialing");
  await seedProfile("own-cancelled");
  await seedSub("own-cancelled", "cancelled");
  await seedProfile("no-sub");

  // Household coverage: subscriber + covered partner share hh-1; a
  // sub-less pair shares hh-2 (nobody pays → nobody eligible).
  await seedProfile("hh-subscriber", { householdId: "hh-1" });
  await seedSub("hh-subscriber", "active");
  await seedProfile("hh-partner", { householdId: "hh-1" });
  await seedProfile("hh-free-a", { householdId: "hh-2" });
  await seedProfile("hh-free-b", { householdId: "hh-2" });

  // Sponsored seats: active vs lapsed (coach row satisfies the FK).
  await seedProfile("coach-1", { role: "coach" });
  await seedProfile("sponsored-active");
  await core
    .prepare(`INSERT INTO sponsored_seats (id, coach_id, client_user_id, status) VALUES ('seat-1', 'coach-1', 'sponsored-active', 'active')`)
    .run();
  await seedProfile("sponsored-lapsed");
  await core
    .prepare(`INSERT INTO sponsored_seats (id, coach_id, client_user_id, status, ended_at) VALUES ('seat-2', 'coach-1', 'sponsored-lapsed', 'lapsed', '2026-06-01T00:00:00Z')`)
    .run();

  // Admin two-signal: role+email must BOTH match.
  await seedProfile("admin-real", { role: "admin", email: ADMIN_EMAIL });
  await seedProfile("admin-role-only", { role: "admin", email: "other@example.com" });
});

describe("ENGAGEMENT_ELIGIBLE_SQL", () => {
  it("selects exactly the entitled set: own sub, household-covered, active seat, two-signal admin", async () => {
    expect(await eligibleIds()).toEqual([
      "admin-real",
      "hh-partner",
      "hh-subscriber",
      "own-active",
      "own-trialing",
      "sponsored-active",
    ]);
  });

  it("household coverage requires a subscribed member — a sub-less household stays excluded", async () => {
    const ids = await eligibleIds();
    expect(ids).not.toContain("hh-free-a");
    expect(ids).not.toContain("hh-free-b");
  });

  it("a revoked/lapsed seat stops engagement immediately (no 14-day grace here)", async () => {
    expect(await eligibleIds()).not.toContain("sponsored-lapsed");
  });

  it("returns each eligible user once even with the multi-clause OR (no fanout dupes)", async () => {
    const ids = await eligibleIds();
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("fails closed on the admin clause when ADMIN_EMAIL is unset", async () => {
    const { results } = await core
      .prepare(`SELECT p.id FROM profiles p WHERE ${ENGAGEMENT_ELIGIBLE_SQL} ORDER BY p.id`)
      .bind(adminEmailBind({}))
      .all<{ id: string }>();
    const ids = (results ?? []).map((r) => r.id);
    expect(ids).not.toContain("admin-real");
    // The entitlement clauses are unaffected by the admin bind.
    expect(ids).toContain("hh-partner");
    expect(ids).toContain("sponsored-active");
  });
});

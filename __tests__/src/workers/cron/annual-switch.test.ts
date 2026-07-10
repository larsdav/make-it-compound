/**
 * Tests for src/workers/cron/annual-switch.ts — the monthly "switch to
 * annual" nudge (one email, once ever per user), split into a producer
 * (`runAnnualSwitchCron`) and a per-user fanout consumer
 * (`annualSwitchOneUser`) in the 2026-07-10 perf audit. The old inline
 * `for(;;)` scan already had a correct once-ever dedup check (`alreadySent`,
 * a notification_log LIKE), but ran it — plus the send + insert — for every
 * row of every page inside ONE cron invocation with no per-run bound, so it
 * re-scanned (and re-dedup-checked) the entire eligible cohort every month.
 * Converting to fanout doesn't touch the dedup LOGIC at all — the exact same
 * `alreadySent` check now runs once per fanout message instead of once per
 * inline loop iteration, bounding the re-scan cost per message.
 *
 * Producer guarantees:
 *   • the scan targets MONTHLY-cycle subs (`plan='monthly'` — cycle lives in
 *     `plan`, orthogonal to plan_tier) that are `active` (not trialing) with
 *     NO pending cancellation (cancel_at_period_end = 0) and tenure ≥90 days
 *     (subscriptions.created_at), and applies the standard consumer-drip
 *     gates (role NOT IN coach/admin, deletion guard, product_updates)
 *   • it enqueues one FANOUT_QUEUE message per candidate id (no per-user work
 *     inline) and is keyset-paginated
 *
 * Consumer (annualSwitchOneUser) guarantees:
 *   • re-verifies the once-ever notification_log dedup before doing anything
 *   • re-reads full_name/plan_tier fresh (not carried in the message) so the
 *     enqueued message carries the RIGHT tier's savings even if it changed
 *     between scan and processing; a vanished subscription/profile is a
 *     silent no-op
 *   • dedup INSERT written AFTER the enqueue; a thrown error leaves no
 *     dedup row so the fanout queue retries the message
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { runAnnualSwitchCron, annualSwitchOneUser } from "@/src/workers/cron/annual-switch";
import {
  ANNUAL_SWITCH_MIN_TENURE_DAYS,
  annualSwitchSubject,
} from "@/lib/email/templates/annual-switch";

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("runAnnualSwitchCron — producer scan", () => {
  it("scan targets active monthly subs with no pending cancellation and applies the standard gates, keyset-paginated", async () => {
    const env = createMockEnv();

    await runAnnualSwitchCron(env as never);

    const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("s.plan = 'monthly'");
    expect(sql).toContain("s.status = 'active'");
    // No pending cancel-at-period-end — nudging someone already leaving is noise.
    expect(sql).toContain("s.cancel_at_period_end = 0");
    // Tenure gate binds a cutoff on the subscription row's age.
    expect(sql).toContain("s.created_at <= ?");
    // Consumer-drip gates; the role clause also excludes the founder-admin.
    expect(sql).toContain("p.role NOT IN ('coach','admin')");
    expect(sql).toContain("p.deletion_scheduled_at IS NULL");
    expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
    // Keyset pagination.
    expect(sql).toContain("p.id > ?");
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("binds the ≥90-day tenure cutoff and a 1,000-row keyset page", async () => {
    jest.useFakeTimers({ now: new Date("2026-07-09T09:00:00.000Z") });
    const env = createMockEnv();

    await runAnnualSwitchCron(env as never);

    const [cutoff, cursor, page] = env.DB_CORE._stmt.bind.mock.calls[0];
    expect(cutoff).toBe(
      new Date(Date.now() - ANNUAL_SWITCH_MIN_TENURE_DAYS * 86_400_000).toISOString(),
    );
    expect(ANNUAL_SWITCH_MIN_TENURE_DAYS).toBe(90);
    expect(cursor).toBe("");
    expect(page).toBe(1_000);
  });

  it("enqueues one FANOUT_QUEUE message per candidate id, no per-user work inline", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [{ user_id: "user-1" }], meta: {}, success: true })
      .mockResolvedValue({ results: [], meta: {}, success: true });

    await runAnnualSwitchCron(env as never);

    expect(env.FANOUT_QUEUE.sendBatch).toHaveBeenCalledTimes(1);
    const batch = env.FANOUT_QUEUE.sendBatch.mock.calls[0][0] as Array<{ body: unknown }>;
    expect(batch.map((m) => m.body)).toEqual([{ kind: "annual_switch", userId: "user-1" }]);
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("logs and no-ops when FANOUT_QUEUE is unbound", async () => {
    const env = createMockEnv();
    const withoutFanout = { ...env, FANOUT_QUEUE: undefined };

    await runAnnualSwitchCron(withoutFanout as never);

    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });
});

describe("annualSwitchOneUser — fanout consumer", () => {
  it("re-reads full_name/plan_tier fresh and enqueues annual_switch carrying the row's plan_tier", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null) // alreadySent
      .mockResolvedValueOnce({ full_name: "Jane Doe", plan_tier: "plus" }); // fresh row read

    await annualSwitchOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
      type:      "annual_switch",
      userId:    "user-1",
      firstName: "Jane",
      tier:      "plus",
    });

    expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
    const insertArgs = env.DB_CORE._stmt.bind.mock.calls.at(-1)!;
    expect(insertArgs[1]).toBe("user-1");
    expect(insertArgs[3]).toBe(`annual_switch:${annualSwitchSubject("plus")}`);
  });

  it("skips a user whose once-ever dedup row already exists — never re-reads the row", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ hit: 1 }); // alreadySent hits

    await annualSwitchOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
    expect(env.DB_CORE.prepare).toHaveBeenCalledTimes(1); // only the dedup check ran
    const dedupSql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(dedupSql).toContain("email_subject LIKE 'annual_switch:%'");
  });

  it("silently no-ops when the subscription/profile vanished between scan and processing", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null) // alreadySent
      .mockResolvedValueOnce(null); // row gone

    await annualSwitchOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("greets 'there' when the profile has no full_name", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ full_name: null, plan_tier: "base" });

    await annualSwitchOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: "there" }),
    );
  });

  it("a thrown send error propagates (no dedup row) so the fanout queue retries the message", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ full_name: "Ann A", plan_tier: "base" });
    env.EMAIL_QUEUE.send.mockRejectedValueOnce(new Error("queue down"));

    await expect(annualSwitchOneUser("user-1", env as never)).rejects.toThrow("queue down");
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });
});

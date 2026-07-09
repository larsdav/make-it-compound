/**
 * Tests for runAnnualSwitchCron (src/workers/cron/annual-switch.ts) — the
 * monthly "switch to annual" nudge (one email, once ever per user).
 *
 * Guarantees:
 *   • the scan targets MONTHLY-cycle subs (`plan='monthly'` — cycle lives in
 *     `plan`, orthogonal to plan_tier) that are `active` (not trialing) with
 *     NO pending cancellation (cancel_at_period_end = 0) and tenure ≥90 days
 *     (subscriptions.created_at), and applies the standard consumer-drip
 *     gates (role NOT IN coach/admin — also excludes the founder-admin —
 *     deletion guard, product_updates unsubscribe)
 *   • the enqueued message carries the row's plan_tier so the template can
 *     derive the RIGHT tier's savings from pricing-constants
 *   • once ever via notification_log `annual_switch:%`, dedup INSERT written
 *     AFTER the enqueue
 *   • a per-user failure neither aborts the run nor writes the dedup row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { runAnnualSwitchCron } from "@/src/workers/cron/annual-switch";
import {
  ANNUAL_SWITCH_MIN_TENURE_DAYS,
  annualSwitchSubject,
} from "@/lib/email/templates/annual-switch";

type Candidate = { user_id: string; full_name: string | null; plan_tier: string };

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return { user_id: "user-1", full_name: "Jane Doe", plan_tier: "base", ...overrides };
}

function withCandidates(env: ReturnType<typeof createMockEnv>, rows: Candidate[]) {
  env.DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: rows, meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

it("scan targets active monthly subs with no pending cancellation and applies the standard gates", async () => {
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

it("binds the ≥90-day tenure cutoff", async () => {
  jest.useFakeTimers({ now: new Date("2026-07-09T09:00:00.000Z") });
  const env = createMockEnv();

  await runAnnualSwitchCron(env as never);

  const [cutoff, cursor, page] = env.DB_CORE._stmt.bind.mock.calls[0];
  expect(cutoff).toBe(
    new Date(Date.now() - ANNUAL_SWITCH_MIN_TENURE_DAYS * 86_400_000).toISOString(),
  );
  expect(ANNUAL_SWITCH_MIN_TENURE_DAYS).toBe(90);
  expect(cursor).toBe("");
  expect(page).toBe(200);
});

it("enqueues annual_switch carrying the row's plan_tier and writes the once-ever dedup row after the enqueue", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ plan_tier: "plus" })]);

  await runAnnualSwitchCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type:      "annual_switch",
    userId:    "user-1",
    firstName: "Jane",
    tier:      "plus",
  });

  // Bind calls: [0] scan, [1] alreadySent, [2] the dedup INSERT.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[2];
  expect(insertArgs[1]).toBe("user-1");
  expect(insertArgs[3]).toBe(`annual_switch:${annualSwitchSubject("plus")}`);
});

it("skips a user whose once-ever dedup row already exists", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate()]);
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runAnnualSwitchCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  const dedupSql = env.DB_CORE.prepare.mock.calls[1][0] as string;
  expect(dedupSql).toContain("email_subject LIKE 'annual_switch:%'");
});

it("greets 'there' when the profile has no full_name", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ full_name: null })]);

  await runAnnualSwitchCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: "there" }),
  );
});

it("a failed enqueue neither writes that user's dedup row nor aborts the run", async () => {
  const env = createMockEnv();
  withCandidates(env, [
    candidate({ user_id: "user-1", full_name: "Ann A" }),
    candidate({ user_id: "user-2", full_name: "Bob B" }),
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runAnnualSwitchCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (user-2); user-1 retries next month.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  expect(env.DB_CORE._stmt.bind.mock.calls[3][1]).toBe("user-2");
});

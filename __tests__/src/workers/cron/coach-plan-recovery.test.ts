/**
 * Tests for runCoachPlanRecoveryCron (src/workers/cron/coach-plan-recovery.ts)
 * — the once-ever "approved but never picked a plan" recovery email.
 *
 * Guarantees:
 *   • the scan targets approved coach_profiles ≥3 days old with NO
 *     coach_subscriptions row AT ALL (a cancelled/past_due row = they DID
 *     subscribe once — churned, not "never subscribed"), applies the winback
 *     unsubscribe gate + deletion guard, and excludes the platform-admin
 *     founder via the two-signal check
 *   • once ever: an existing notification_log `coach_plan_recovery:%` row
 *     skips; a coach already covered by the LEGACY day-7 KV activation
 *     reminder (coach:activation_reminder:<id>) is skipped too — one
 *     recovery conversation per coach across both crons
 *   • one EMAIL_QUEUE message ({type:"coach_plan_recovery", userId,
 *     firstName}) plus the dedup INSERT written AFTER the enqueue
 *   • a per-coach failure neither aborts the run nor writes the dedup row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { runCoachPlanRecoveryCron } from "@/src/workers/cron/coach-plan-recovery";
import {
  COACH_PLAN_RECOVERY_OFFSET_DAYS,
  COACH_PLAN_RECOVERY_SUBJECT,
} from "@/lib/email/templates/coach-funnel";

type Candidate = { user_id: string; full_name: string | null };

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return { user_id: "coach-1", full_name: "Jane Doe", ...overrides };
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

it("scan targets approved coaches with NO subscription row and applies the standard gates", async () => {
  const env = createMockEnv();

  await runCoachPlanRecoveryCron(env as never);

  const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("cp.application_status = 'approved'");
  expect(sql).toContain("cp.approved_at IS NOT NULL");
  // "Never subscribed" = no coach_subscriptions row at all — a cancelled or
  // past_due row means they subscribed once (churn, not recovery).
  expect(sql).toMatch(
    /AND NOT EXISTS \(\s*SELECT 1 FROM coach_subscriptions cs WHERE cs\.coach_id = cp\.id\s*\)/,
  );
  expect(sql).toContain("p.deletion_scheduled_at IS NULL");
  expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
  // Founder exclusion — the two-signal check, never role alone.
  expect(sql).toContain("NOT (p.role = 'admin' AND lower(p.email) = ?)");
  // Keyset pagination.
  expect(sql).toContain("cp.id > ?");
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("binds the ≥3-day approval cutoff and the lowercased founder email", async () => {
  jest.useFakeTimers({ now: new Date("2026-07-09T09:00:00.000Z") });
  const env = createMockEnv();

  await runCoachPlanRecoveryCron(env as never);

  const [cutoff, adminEmail, cursor, page] = env.DB_CORE._stmt.bind.mock.calls[0];
  expect(cutoff).toBe(
    new Date(Date.now() - COACH_PLAN_RECOVERY_OFFSET_DAYS * 86_400_000).toISOString(),
  );
  expect(adminEmail).toBe("admin@test.com");
  expect(cursor).toBe("");
  expect(page).toBe(200);
});

it("enqueues coach_plan_recovery and writes the once-ever dedup row after the enqueue", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate()]);

  await runCoachPlanRecoveryCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type:      "coach_plan_recovery",
    userId:    "coach-1",
    firstName: "Jane",
  });

  // Bind calls: [0] scan, [1] alreadySent, [2] the dedup INSERT.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[2];
  expect(insertArgs[1]).toBe("coach-1");
  expect(insertArgs[3]).toBe(`coach_plan_recovery:${COACH_PLAN_RECOVERY_SUBJECT}`);
  // The legacy day-7 reminder KV marker was consulted.
  expect(env.KV_CACHE.get).toHaveBeenCalledWith("coach:activation_reminder:coach-1");
});

it("skips a coach whose once-ever dedup row already exists", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate()]);
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runCoachPlanRecoveryCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("skips a coach the LEGACY day-7 activation reminder already covered (backlog guard)", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate()]);
  env.KV_CACHE.get.mockResolvedValue("2026-05-01T00:00:00.000Z");

  await runCoachPlanRecoveryCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("greets 'there' when the profile has no full_name", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ full_name: null })]);

  await runCoachPlanRecoveryCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: "there" }),
  );
});

it("a failed enqueue neither writes that coach's dedup row nor aborts the run", async () => {
  const env = createMockEnv();
  withCandidates(env, [
    candidate({ user_id: "coach-1", full_name: "Ann A" }),
    candidate({ user_id: "coach-2", full_name: "Bob B" }),
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runCoachPlanRecoveryCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (coach-2); coach-1 retries tomorrow.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  // Bind calls: [0] scan, [1] alreadySent c1 (send fails), [2] alreadySent c2,
  // [3] the c2 INSERT.
  expect(env.DB_CORE._stmt.bind.mock.calls[3][1]).toBe("coach-2");
});

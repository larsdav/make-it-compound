/**
 * Tests for runCoachSeatUtilizationCron (src/workers/cron/
 * coach-seat-utilization.ts) — the monthly unused-sponsored-seat nudge
 * (dispatcher-gated to the 1st, like runMonthlyReportCron).
 *
 * Guarantees:
 *   • the scan targets LIVE coach subs only (active, or trialing with an
 *     unexpired trial — the sponsorship coachSubLive rule), applies the
 *     winback unsubscribe gate + deletion guard, and excludes the
 *     platform-admin founder via the two-signal check
 *   • unused = plan's includedSponsoredSeats (COACH_PLAN_BY_KEY) − active
 *     sponsored_seats count; below the 3-seat floor never sends — which by
 *     construction covers a coach AT or OVER their allotment, and an
 *     unknown plan (0 included) never sends
 *   • once per calendar month via notification_log
 *     (`coach_seats:<YYYY-MM>:%`), written AFTER the enqueue
 *   • one EMAIL_QUEUE message ({type:"coach_seat_utilization", userId,
 *     firstName, unusedSeats, plan}); a per-coach failure never aborts the run
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { runCoachSeatUtilizationCron } from "@/src/workers/cron/coach-seat-utilization";
import { coachSeatUtilizationSubject } from "@/lib/email/templates/coach-funnel";

type Candidate = {
  user_id:      string;
  full_name:    string | null;
  plan:         string;
  active_seats: number;
};

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    user_id:      "coach-1",
    full_name:    "Jane Doe",
    plan:         "growth", // 30 included seats
    active_seats: 0,
    ...overrides,
  };
}

function withCandidates(env: ReturnType<typeof createMockEnv>, rows: Candidate[]) {
  env.DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: rows, meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
}

const MONTH = new Date().toISOString().slice(0, 7);

beforeEach(() => {
  jest.clearAllMocks();
});

it("scan targets live coach subs, counts only ACTIVE seats, and applies the standard gates", async () => {
  const env = createMockEnv();

  await runCoachSeatUtilizationCron(env as never);

  const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  // Liveness mirrors lib/coach/sponsorship coachSubLive: active, or trialing
  // with an unexpired (or open-ended) trial.
  expect(sql).toContain("cs.status = 'active'");
  expect(sql).toContain("cs.status = 'trialing' AND (cs.trial_ends_at IS NULL OR cs.trial_ends_at > ?)");
  // Only non-ended seats count as used.
  expect(sql).toContain("ss.status = 'active'");
  expect(sql).toContain("p.deletion_scheduled_at IS NULL");
  expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
  // Founder exclusion — the two-signal check, never role alone.
  expect(sql).toContain("NOT (p.role = 'admin' AND lower(p.email) = ?)");
  // Keyset pagination.
  expect(sql).toContain("cs.coach_id > ?");
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("sends when unused ≥ 3, carrying the computed unusedSeats + plan in the payload", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ active_seats: 27 })]); // 30 − 27 = 3

  await runCoachSeatUtilizationCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type:        "coach_seat_utilization",
    userId:      "coach-1",
    firstName:   "Jane",
    unusedSeats: 3,
    plan:        "growth",
  });

  // Bind calls: [0] scan, [1] alreadySentThisMonth, [2] the dedup INSERT.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[2];
  expect(insertArgs[1]).toBe("coach-1");
  expect(insertArgs[3]).toBe(`coach_seats:${MONTH}:${coachSeatUtilizationSubject(3)}`);
  // The monthly dedup probe is scoped to the CURRENT calendar month.
  expect(env.DB_CORE._stmt.bind.mock.calls[1]).toEqual(["coach-1", `coach_seats:${MONTH}:%`]);
});

it("never sends below the 3-unused-seat floor", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ active_seats: 28 })]); // 30 − 28 = 2

  await runCoachSeatUtilizationCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("never sends to a coach AT or OVER their allotment", async () => {
  const env = createMockEnv();
  withCandidates(env, [
    candidate({ user_id: "coach-at",   plan: "starter", active_seats: 10 }), // unused 0
    candidate({ user_id: "coach-over", plan: "starter", active_seats: 12 }), // unused −2
  ]);

  await runCoachSeatUtilizationCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("an unknown/legacy plan resolves to 0 included seats and never sends", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ plan: "mystery_tier", active_seats: 0 })]);

  await runCoachSeatUtilizationCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("skips a coach already logged this month — one email per month max", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ active_seats: 0 })]); // 30 unused
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runCoachSeatUtilizationCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("a failed enqueue neither writes that coach's dedup row nor aborts the run", async () => {
  const env = createMockEnv();
  withCandidates(env, [
    candidate({ user_id: "coach-1", full_name: "Ann A", active_seats: 0 }),
    candidate({ user_id: "coach-2", full_name: "Bob B", active_seats: 0 }),
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runCoachSeatUtilizationCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (coach-2); coach-1 has no row this month.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  // Bind calls: [0] scan, [1] alreadySent c1 (send fails), [2] alreadySent c2,
  // [3] the c2 INSERT.
  expect(env.DB_CORE._stmt.bind.mock.calls[3][1]).toBe("coach-2");
});

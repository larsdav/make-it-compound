/**
 * Tests for runCoachOnboardingDripCron (src/workers/cron/
 * coach-onboarding-drip.ts) — the daily day-1/3/7 new-coach onboarding drip
 * producer.
 *
 * Guarantees:
 *   • the candidate scan targets live subs only (trialing/active), applies
 *     the winback unsubscribe gate, skips deletion-scheduled accounts,
 *     excludes the platform-admin founder via the two-signal check
 *     (role='admin' AND email = ADMIN_EMAIL — inverse of
 *     ENGAGEMENT_ELIGIBLE_SQL), and drops fully-launched coaches (active
 *     client AND branding-or-method configured) out of the whole sequence
 *   • each step selects a half-open sub-age window
 *     [offset, offset + tolerance) days — a missed cron day stretches the
 *     sequence (activation-drip property), and the windows never overlap
 *   • step-level skip-when-done: day 1 skips a coach with a client
 *     connection OR any sent client_invitations row (DB_SESSIONS probe);
 *     day 3 skips a coach flagged customized. Skips write NO dedup row.
 *   • one EMAIL_QUEUE message per candidate ({type:"coach_onboarding", step,
 *     userId, firstName, plan} — the consumer's KV idempotency key is
 *     coach_onboarding:<email>:<step>, so the payload must be exact) plus a
 *     notification_log dedup row (`coach_onboarding:<step>:…`) written AFTER
 *     the enqueue succeeds
 *   • an already-logged (coach, step) is skipped; a per-coach enqueue failure
 *     neither aborts the stage nor writes that coach's dedup row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import {
  runCoachOnboardingDripCron,
  COACH_ONBOARDING_WINDOW_TOLERANCE_DAYS,
} from "@/src/workers/cron/coach-onboarding-drip";
import {
  COACH_ONBOARDING_STEP_OFFSET_DAYS,
  COACH_ONBOARDING_STEP_SUBJECTS,
} from "@/lib/email/templates/coach-funnel";

type Candidate = {
  user_id:        string;
  full_name:      string | null;
  plan:           string;
  has_connection: number;
  customized:     number;
};

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    user_id:        "coach-1",
    full_name:      "Jane Doe",
    plan:           "starter",
    has_connection: 0,
    customized:     0,
    ...overrides,
  };
}

/** Feed rows to the FIRST stage scan (day_1); later scans get the default []. */
function withDay1Candidates(env: ReturnType<typeof createMockEnv>, rows: Candidate[]) {
  env.DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: rows, meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
}

/** Feed rows to the SECOND stage scan (day_3). */
function withDay3Candidates(env: ReturnType<typeof createMockEnv>, rows: Candidate[]) {
  env.DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: [], meta: {}, success: true })
    .mockResolvedValueOnce({ results: rows, meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

it("scan targets live subs, applies the unsub/deletion gates, excludes the founder, and stops launched coaches", async () => {
  const env = createMockEnv();

  await runCoachOnboardingDripCron(env as never);

  const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("cs.status IN ('trialing','active')");
  expect(sql).toContain("p.deletion_scheduled_at IS NULL");
  // Same unsubscribe gate as winback/activation.
  expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
  // Founder exclusion — the two-signal check, never role alone.
  expect(sql).toContain("NOT (p.role = 'admin' AND lower(p.email) = ?)");
  // Stop condition: ≥1 ACTIVE client AND (branding OR method configured).
  expect(sql).toMatch(
    /AND NOT \(\s*EXISTS \(\s*SELECT 1 FROM coach_connections ac\s*WHERE ac\.coach_id = cs\.coach_id AND ac\.status = 'active'\s*\)\s*AND \(cp\.brand_logo_r2_key IS NOT NULL\s*OR cp\.brand_tagline IS NOT NULL\s*OR \(st\.coach_id IS NOT NULL AND st\.updated_at > st\.created_at\)\)/,
  );
  // The seeded coach_settings row (updated_at == created_at) must NOT count
  // as configured — only a real save bumps updated_at past created_at.
  expect(sql).toContain("st.updated_at > st.created_at");
  // Keyset pagination (winback pattern).
  expect(sql).toContain("cs.coach_id > ?");
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("each step scans the half-open window [offset, offset+tolerance) days with the founder-email bind", async () => {
  jest.useFakeTimers({ now: new Date("2026-07-09T09:00:00.000Z") });
  const env = createMockEnv();

  await runCoachOnboardingDripCron(env as never);

  const DAY_MS = 86_400_000;
  const now = Date.now();
  // The first three bind calls are the three stage scans, in step order.
  (["day_1", "day_3", "day_7"] as const).forEach((step, i) => {
    const offset = COACH_ONBOARDING_STEP_OFFSET_DAYS[step];
    const [oldest, newest, adminEmail, cursor, page] = env.DB_CORE._stmt.bind.mock.calls[i];
    expect(oldest).toBe(new Date(now - (offset + COACH_ONBOARDING_WINDOW_TOLERANCE_DAYS) * DAY_MS).toISOString());
    expect(newest).toBe(new Date(now - offset * DAY_MS).toISOString());
    expect(adminEmail).toBe("admin@test.com"); // adminEmailBind(env), lowercased
    expect(cursor).toBe("");
    expect(page).toBe(200);
  });
  // Tolerance of 2 keeps day_1 [1,3) contiguous with day_3 [3,5) and the
  // windows non-overlapping — one run sends at most one step per coach.
  expect(COACH_ONBOARDING_WINDOW_TOLERANCE_DAYS).toBe(2);
});

it("enqueues coach_onboarding (with plan) and writes the notification_log dedup row after the enqueue", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate()]);

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type:      "coach_onboarding",
    step:      "day_1",
    userId:    "coach-1",
    firstName: "Jane",
    plan:      "starter",
  });

  // Bind calls: [0..2] stage scans, [3] alreadySent, [4] the dedup INSERT.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[4];
  expect(insertArgs[1]).toBe("coach-1");
  expect(insertArgs[3]).toBe(`coach_onboarding:day_1:${COACH_ONBOARDING_STEP_SUBJECTS.day_1}`);
  // The dedup probe scoped to this step (LIKE 'coach_onboarding:<step>:%').
  expect(env.DB_CORE._stmt.bind.mock.calls[3]).toEqual(["coach-1", "coach_onboarding:day_1:%"]);
  // The day-1 invite probe hit compound-sessions (client_invitations).
  const sessionsSql = env.DB_SESSIONS.prepare.mock.calls[0][0] as string;
  expect(sessionsSql).toContain("client_invitations");
});

it("day 1 skips a coach who already has a client connection — no email, no dedup row", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate({ has_connection: 1 })]);

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  // Skip short-circuits before the sessions probe and the dedup probe.
  expect(env.DB_SESSIONS.prepare).not.toHaveBeenCalled();
});

it("day 1 skips a coach who has ever sent a client invitation (sessions probe)", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate()]);
  env.DB_SESSIONS._stmt.first.mockResolvedValue({ hit: 1 });

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("day 3 skips a coach flagged customized (branding or methodology configured)", async () => {
  const env = createMockEnv();
  withDay3Candidates(env, [candidate({ customized: 1 })]);

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("day 3 sends to a not-yet-customized coach", async () => {
  const env = createMockEnv();
  withDay3Candidates(env, [candidate({ plan: "pro" })]);

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "coach_onboarding", step: "day_3", plan: "pro" }),
  );
});

it("skips a coach whose (step) dedup row already exists — once per coach per step, ever", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate()]);
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("greets 'there' when the profile has no full_name", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate({ full_name: null })]);

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: "there" }),
  );
});

it("a failed enqueue neither writes that coach's dedup row nor aborts the stage", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [
    candidate({ user_id: "coach-1", full_name: "Ann A" }),
    candidate({ user_id: "coach-2", full_name: "Bob B" }),
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runCoachOnboardingDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (coach-2). coach-1's row was NOT written, so
  // the tolerance window retries them tomorrow.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  // Bind calls: [0..2] scans, [3] alreadySent c1 (send fails, no insert),
  // [4] alreadySent c2, [5] the c2 INSERT.
  expect(env.DB_CORE._stmt.bind.mock.calls[5][1]).toBe("coach-2");
});

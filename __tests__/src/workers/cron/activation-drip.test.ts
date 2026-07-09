/**
 * Tests for runActivationDripCron (src/workers/cron/activation-drip.ts) — the
 * daily day-1/3/7 new-signup activation drip producer.
 *
 * Guarantees:
 *   • the candidate scan excludes coaches/admins, deletion-scheduled accounts,
 *     unsubscribed users (COALESCE(product_updates_enabled, 1) = 1 — the same
 *     gate winback uses), ACTIVATED users (onboarding completed AND ≥1
 *     connected Plaid Item — so activating mid-sequence stops later steps for
 *     free), and household members whose owner has a connected Item
 *   • each step selects a half-open signup window
 *     [offset, offset + ACTIVATION_WINDOW_TOLERANCE_DAYS) days — a missed
 *     cron day stretches the sequence (coach-nurture property) instead of
 *     skipping the cohort, and the windows never overlap
 *   • one EMAIL_QUEUE message per candidate ({type:"activation_nudge", step,
 *     userId, firstName} — the consumer's KV idempotency key is
 *     activation_nudge:<email>:<step>, so the payload must be exact) plus a
 *     notification_log dedup row (`activation:<step>:…`) written AFTER the
 *     enqueue succeeds
 *   • an already-logged (user, step) is skipped; a per-user enqueue failure
 *     neither aborts the stage nor writes that user's dedup row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import {
  runActivationDripCron,
  ACTIVATION_WINDOW_TOLERANCE_DAYS,
} from "@/src/workers/cron/activation-drip";
import {
  ACTIVATION_STEP_OFFSET_DAYS,
  ACTIVATION_STEP_SUBJECTS,
} from "@/lib/email/templates/activation-drip";

type Candidate = { user_id: string; full_name: string | null };

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return { user_id: "user-1", full_name: "Jane Doe", ...overrides };
}

/** Feed rows to the FIRST stage scan (day_1); later scans get the default []. */
function withDay1Candidates(env: ReturnType<typeof createMockEnv>, rows: Candidate[]) {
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

it("scan excludes coaches/admins, deleted, unsubscribed, activated, and owner-covered household members", async () => {
  const env = createMockEnv();

  await runActivationDripCron(env as never);

  const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("p.role NOT IN ('coach','admin')");
  expect(sql).toContain("p.deletion_scheduled_at IS NULL");
  // Same unsubscribe gate as winback — the one-click List-Unsubscribe
  // endpoint flips product_updates_enabled to 0.
  expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
  // Activated = onboarding completed AND a connected (non-disconnected)
  // Plaid Item — excluded, so a mid-sequence activation stops later steps.
  expect(sql).toMatch(
    /AND NOT \(\s*p\.onboarding_completed_at IS NOT NULL\s*AND EXISTS \(\s*SELECT 1 FROM plaid_items pi\s*WHERE pi\.user_id = p\.id AND pi\.status != 'disconnected'/,
  );
  // Household members whose OWNER has a connected Item are covered — skip.
  expect(sql).toContain("LEFT JOIN households h ON h.id = p.household_id AND h.owner_id <> p.id");
  expect(sql).toMatch(
    /AND NOT \(\s*h\.id IS NOT NULL\s*AND EXISTS \(\s*SELECT 1 FROM plaid_items oi\s*WHERE oi\.user_id = h\.owner_id AND oi\.status != 'disconnected'/,
  );
  // Keyset pagination (winback pattern).
  expect(sql).toContain("p.id > ?");
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("each step scans the half-open window [offset, offset+tolerance) days — stretch, never skip", async () => {
  jest.useFakeTimers({ now: new Date("2026-07-09T09:00:00.000Z") });
  const env = createMockEnv();

  await runActivationDripCron(env as never);

  const DAY_MS = 86_400_000;
  const now = Date.now();
  // The first three bind calls are the three stage scans, in step order.
  (["day_1", "day_3", "day_7"] as const).forEach((step, i) => {
    const offset = ACTIVATION_STEP_OFFSET_DAYS[step];
    const [oldest, newest, cursor, page] = env.DB_CORE._stmt.bind.mock.calls[i];
    expect(oldest).toBe(new Date(now - (offset + ACTIVATION_WINDOW_TOLERANCE_DAYS) * DAY_MS).toISOString());
    expect(newest).toBe(new Date(now - offset * DAY_MS).toISOString());
    expect(cursor).toBe("");
    expect(page).toBe(500);
  });
  // Tolerance of 2 keeps day_1 [1,3) contiguous with day_3 [3,5) and the
  // windows non-overlapping — one run sends at most one step per user.
  expect(ACTIVATION_WINDOW_TOLERANCE_DAYS).toBe(2);
});

it("enqueues activation_nudge and writes the notification_log dedup row after the enqueue", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate()]);

  await runActivationDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type:      "activation_nudge",
    step:      "day_1",
    userId:    "user-1",
    firstName: "Jane",
  });

  // Bind calls: [0..2] stage scans, [3] alreadySent, [4] the dedup INSERT.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[4];
  expect(insertArgs[1]).toBe("user-1");
  expect(insertArgs[3]).toBe(`activation:day_1:${ACTIVATION_STEP_SUBJECTS.day_1}`);
  // The dedup probe scoped to this step (LIKE 'activation:<step>:%').
  expect(env.DB_CORE._stmt.bind.mock.calls[3]).toEqual(["user-1", "activation:day_1:%"]);
});

it("skips a user whose (step) dedup row already exists — once per user per step, ever", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate()]);
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runActivationDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("greets 'there' when the profile has no full_name", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [candidate({ full_name: null })]);

  await runActivationDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: "there" }),
  );
});

it("a failed enqueue neither writes that user's dedup row nor aborts the stage", async () => {
  const env = createMockEnv();
  withDay1Candidates(env, [
    candidate({ user_id: "user-1", full_name: "Ann A" }),
    candidate({ user_id: "user-2", full_name: "Bob B" }),
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runActivationDripCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (user-2). user-1's row was NOT written, so the
  // tolerance window retries them tomorrow.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  // Bind calls: [0..2] scans, [3] alreadySent u1 (send fails, no insert),
  // [4] alreadySent u2, [5] the u2 INSERT.
  expect(env.DB_CORE._stmt.bind.mock.calls[5][1]).toBe("user-2");
});

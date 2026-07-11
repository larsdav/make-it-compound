/**
 * Tests for runCoachReengagementCron (src/workers/cron/coach-reengagement.ts)
 * — the daily applied-but-no-plan coach drip producer (Track A2).
 *
 * Guarantees (mirror coach-nurture.test.ts, plus the compound-core gate):
 *   • the due-row scan excludes unsubscribed/completed enrollments, stops at
 *     step 3, gates each step on the day-offset CASE built from
 *     COACH_REENGAGEMENT_STEP_OFFSET_DAYS (>= due date — a missed cron day
 *     never skips a step), and honors a coach_nurture-channel unsubscribe on
 *     the same email
 *   • each due row is gated against compound-core at send time: a
 *     coach_subscriptions row / rejected application / scheduled deletion is
 *     a TERMINAL skip (completed_at, no send, ever); a product_updates
 *     opt-out stamps unsubscribed_at; a still-pending application DEFERS
 *     (no send, no advance, no stamp)
 *   • one EMAIL_QUEUE message per sendable applicant, carrying
 *     type/email/step and the row's stored unsubscribe token (the consumer's
 *     KV idempotency key is coach_reengagement:<email>:<step>, so the
 *     payload must be exact)
 *   • the row advances exactly one step per run, guarded on the step we read
 *     (concurrency no-op), and step 3 stamps completed_at
 *   • the batch cap (200) is enforced; a per-applicant enqueue failure
 *     neither aborts the batch nor advances that applicant's row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import {
  runCoachReengagementCron,
  COACH_REENGAGEMENT_BATCH_CAP,
} from "@/src/workers/cron/coach-reengagement";

type DueRow = {
  id: string;
  user_id: string;
  email: string;
  first_name: string | null;
  unsubscribe_token: string;
  last_step_sent: number;
};

type GateRow = {
  application_status: string;
  deletion_scheduled_at: string | null;
  product_updates_enabled: number;
  has_subscription: number;
};

function dueRow(overrides: Partial<DueRow> = {}): DueRow {
  return {
    id: "enr-1",
    user_id: "user-1",
    email: "coach@example.com",
    first_name: "Jane",
    unsubscribe_token: "a".repeat(48),
    last_step_sent: 0,
    ...overrides,
  };
}

/** Approved, no subscription, marketing on — the sendable applicant. */
function sendableGate(overrides: Partial<GateRow> = {}): GateRow {
  return {
    application_status: "approved",
    deletion_scheduled_at: null,
    product_updates_enabled: 1,
    has_subscription: 0,
    ...overrides,
  };
}

function withDueRows(env: ReturnType<typeof createMockEnv>, rows: DueRow[]) {
  env.DB_AUDIT._stmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });
}

function withGate(env: ReturnType<typeof createMockEnv>, gate: GateRow | null) {
  env.DB_CORE._stmt.first.mockResolvedValue(gate);
}

beforeEach(() => {
  jest.clearAllMocks();
});

it("scans only active enrollments, due by the day-offset CASE, honoring nurture unsubscribes, capped", async () => {
  const env = createMockEnv();
  withDueRows(env, []);

  await runCoachReengagementCron(env as never);

  const sql = env.DB_AUDIT.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("unsubscribed_at IS NULL");
  expect(sql).toContain("completed_at IS NULL");
  expect(sql).toContain("last_step_sent < 3");
  // Due-date gate: >= enrolled_at + offset for the NEXT step (3/10/21).
  expect(sql).toContain("julianday('now') >= julianday(enrolled_at)");
  expect(sql).toContain("CASE last_step_sent WHEN 0 THEN 3 WHEN 1 THEN 10 WHEN 2 THEN 21 END");
  // A coach_nurture-channel opt-out on the same email is honored here too.
  expect(sql).toContain("coach_nurture_enrollments");
  expect(sql).toContain("n.unsubscribed_at IS NOT NULL");
  // Cap + 1 so "capped" is distinguishable from "exactly at cap".
  expect(env.DB_AUDIT._stmt.bind).toHaveBeenCalledWith(COACH_REENGAGEMENT_BATCH_CAP + 1);
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("enqueues the next step with the stored unsub token and advances the row", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow({ last_step_sent: 1 })]);
  withGate(env, sendableGate());

  await runCoachReengagementCron(env as never);

  // The compound-core gate is checked per row before any send.
  const gateSql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  expect(gateSql).toContain("coach_subscriptions");
  expect(gateSql).toContain("application_status");
  expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith("user-1");

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type: "coach_reengagement",
    email: "coach@example.com",
    firstName: "Jane",
    step: 2,
    unsubToken: "a".repeat(48),
  });

  // Second DB_AUDIT prepared statement is the guarded advance.
  const updateSql = env.DB_AUDIT.prepare.mock.calls[1][0] as string;
  expect(updateSql).toContain("SET last_step_sent = ?");
  expect(updateSql).toContain("WHERE id = ? AND last_step_sent = ?");
  const args = env.DB_AUDIT._stmt.bind.mock.calls[1];
  expect(args[0]).toBe(2);        // new step
  expect(args[5]).toBe("enr-1");  // row id
  expect(args[6]).toBe(1);        // guard: the step we read
});

it("stamps completed_at when step 3 goes out (CASE WHEN step >= total)", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow({ last_step_sent: 2 })]);
  withGate(env, sendableGate());

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ step: 3 }),
  );
  const updateSql = env.DB_AUDIT.prepare.mock.calls[1][0] as string;
  expect(updateSql).toContain("completed_at   = CASE WHEN ? >= ? THEN ? ELSE completed_at END");
  const args = env.DB_AUDIT._stmt.bind.mock.calls[1];
  expect(args[0]).toBe(3); // new step
  expect(args[2]).toBe(3); // CASE lhs — the step just sent
  expect(args[3]).toBe(3); // CASE rhs — COACH_REENGAGEMENT_STEP_COUNT
});

it("a coach who picked a plan is a TERMINAL skip: completed_at stamped, nothing sent", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow()]);
  withGate(env, sendableGate({ has_subscription: 1 }));

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  const updateSql = env.DB_AUDIT.prepare.mock.calls[1][0] as string;
  expect(updateSql).toContain("SET completed_at = COALESCE(completed_at, ?)");
  expect(env.DB_AUDIT._stmt.bind.mock.calls[1][1]).toBe("enr-1");
});

it("a rejected application is a TERMINAL skip (completed_at, no send)", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow()]);
  withGate(env, sendableGate({ application_status: "rejected" }));

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_AUDIT.prepare.mock.calls[1][0] as string).toContain(
    "SET completed_at = COALESCE(completed_at, ?)",
  );
});

it("a missing profile (account gone) is a TERMINAL skip", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow()]);
  withGate(env, null);

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_AUDIT.prepare.mock.calls[1][0] as string).toContain(
    "SET completed_at = COALESCE(completed_at, ?)",
  );
});

it("a product_updates opt-out stamps unsubscribed_at (permanent), no send", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow()]);
  withGate(env, sendableGate({ product_updates_enabled: 0 }));

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_AUDIT.prepare.mock.calls[1][0] as string).toContain(
    "SET unsubscribed_at = COALESCE(unsubscribed_at, ?)",
  );
});

it("a still-pending application DEFERS: no send, no advance, no stamp", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow()]);
  withGate(env, sendableGate({ application_status: "pending" }));

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  // Only the due-row SELECT touched DB_AUDIT — the row stays due for
  // tomorrow's run (the sequence stretches; step 1 sends after approval).
  expect(env.DB_AUDIT.prepare).toHaveBeenCalledTimes(1);
  expect(env.DB_AUDIT._stmt.run).not.toHaveBeenCalled();
});

it("omits firstName when none was captured (consumer greets 'there')", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow({ first_name: null })]);
  withGate(env, sendableGate());

  await runCoachReengagementCron(env as never);

  const msg = env.EMAIL_QUEUE.send.mock.calls[0][0] as { firstName?: string };
  expect(msg.firstName).toBeUndefined();
});

it("processes at most the batch cap per run", async () => {
  const env = createMockEnv();
  const rows = Array.from({ length: COACH_REENGAGEMENT_BATCH_CAP + 1 }, (_, i) =>
    dueRow({ id: `enr-${i}`, user_id: `user-${i}`, email: `coach${i}@example.com` }),
  );
  withDueRows(env, rows);
  withGate(env, sendableGate());

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(COACH_REENGAGEMENT_BATCH_CAP);
});

it("a failed enqueue neither advances that applicant nor aborts the batch", async () => {
  const env = createMockEnv();
  withDueRows(env, [
    dueRow({ id: "enr-1", user_id: "user-1", email: "a@example.com" }),
    dueRow({ id: "enr-2", user_id: "user-2", email: "b@example.com" }),
  ]);
  withGate(env, sendableGate());
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runCoachReengagementCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE advance ran (the select + one UPDATE): the failed applicant's
  // row is untouched, so tomorrow's run retries the same step.
  expect(env.DB_AUDIT._stmt.run).toHaveBeenCalledTimes(1);
  expect(env.DB_AUDIT._stmt.bind.mock.calls[1][5]).toBe("enr-2");
});

/**
 * Tests for runCoachNurtureCron (src/workers/cron/coach-nurture.ts) — the
 * daily coach-lead drip producer.
 *
 * Guarantees:
 *   • the due-row scan excludes unsubscribed/completed leads, stops at step
 *     5, and gates each step on the day-offset CASE built from
 *     COACH_NURTURE_STEP_OFFSET_DAYS (>= due date — a missed cron day never
 *     skips a step)
 *   • one EMAIL_QUEUE message per due lead, carrying type/email/step and the
 *     row's stored unsubscribe token (the consumer's KV idempotency key is
 *     coach_nurture:<email>:<step>, so the payload must be exact)
 *   • the row advances exactly one step per run, guarded on the step we read
 *     (concurrency no-op), and step 5 stamps completed_at
 *   • the batch cap (200) is enforced; a per-lead enqueue failure neither
 *     aborts the batch nor advances that lead's row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import {
  runCoachNurtureCron,
  COACH_NURTURE_BATCH_CAP,
} from "@/src/workers/cron/coach-nurture";

type DueRow = {
  id: string;
  email: string;
  first_name: string | null;
  unsubscribe_token: string;
  last_step_sent: number;
};

function dueRow(overrides: Partial<DueRow> = {}): DueRow {
  return {
    id: "enr-1",
    email: "coach@example.com",
    first_name: "Jane",
    unsubscribe_token: "a".repeat(48),
    last_step_sent: 0,
    ...overrides,
  };
}

function withDueRows(env: ReturnType<typeof createMockEnv>, rows: DueRow[]) {
  env.DB_AUDIT._stmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });
}

beforeEach(() => {
  jest.clearAllMocks();
});

it("scans only active enrollments, due by the day-offset CASE, capped", async () => {
  const env = createMockEnv();
  withDueRows(env, []);

  await runCoachNurtureCron(env as never);

  const sql = env.DB_AUDIT.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("unsubscribed_at IS NULL");
  expect(sql).toContain("completed_at IS NULL");
  expect(sql).toContain("last_step_sent < 5");
  // Due-date gate: >= enrolled_at + offset for the NEXT step (0/3/7/14/21).
  expect(sql).toContain("julianday('now') >= julianday(enrolled_at)");
  expect(sql).toContain("CASE last_step_sent WHEN 0 THEN 0 WHEN 1 THEN 3 WHEN 2 THEN 7 WHEN 3 THEN 14 WHEN 4 THEN 21 END");
  // Cap + 1 so "capped" is distinguishable from "exactly at cap".
  expect(env.DB_AUDIT._stmt.bind).toHaveBeenCalledWith(COACH_NURTURE_BATCH_CAP + 1);
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("enqueues the next step with the stored unsub token and advances the row", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow({ last_step_sent: 1 })]);

  await runCoachNurtureCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type: "coach_nurture",
    email: "coach@example.com",
    firstName: "Jane",
    step: 2,
    unsubToken: "a".repeat(48),
  });

  // Second prepared statement is the guarded advance.
  const updateSql = env.DB_AUDIT.prepare.mock.calls[1][0] as string;
  expect(updateSql).toContain("SET last_step_sent = ?");
  expect(updateSql).toContain("WHERE id = ? AND last_step_sent = ?");
  const args = env.DB_AUDIT._stmt.bind.mock.calls[1];
  expect(args[0]).toBe(2);        // new step
  expect(args[5]).toBe("enr-1");  // row id
  expect(args[6]).toBe(1);        // guard: the step we read
});

it("stamps completed_at when step 5 goes out (CASE WHEN step >= total)", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow({ last_step_sent: 4 })]);

  await runCoachNurtureCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ step: 5 }),
  );
  const updateSql = env.DB_AUDIT.prepare.mock.calls[1][0] as string;
  expect(updateSql).toContain("completed_at   = CASE WHEN ? >= ? THEN ? ELSE completed_at END");
  const args = env.DB_AUDIT._stmt.bind.mock.calls[1];
  expect(args[0]).toBe(5); // new step
  expect(args[2]).toBe(5); // CASE lhs — the step just sent
  expect(args[3]).toBe(5); // CASE rhs — COACH_NURTURE_STEP_COUNT
});

it("omits firstName when the lead gave none (consumer greets 'there')", async () => {
  const env = createMockEnv();
  withDueRows(env, [dueRow({ first_name: null })]);

  await runCoachNurtureCron(env as never);

  const msg = env.EMAIL_QUEUE.send.mock.calls[0][0] as { firstName?: string };
  expect(msg.firstName).toBeUndefined();
});

it("processes at most the batch cap per run", async () => {
  const env = createMockEnv();
  const rows = Array.from({ length: COACH_NURTURE_BATCH_CAP + 1 }, (_, i) =>
    dueRow({ id: `enr-${i}`, email: `coach${i}@example.com` }),
  );
  withDueRows(env, rows);

  await runCoachNurtureCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(COACH_NURTURE_BATCH_CAP);
});

it("a failed enqueue neither advances that lead nor aborts the batch", async () => {
  const env = createMockEnv();
  withDueRows(env, [
    dueRow({ id: "enr-1", email: "a@example.com" }),
    dueRow({ id: "enr-2", email: "b@example.com" }),
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runCoachNurtureCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE advance ran (the select + one UPDATE): the failed lead's row
  // is untouched, so tomorrow's run retries the same step.
  expect(env.DB_AUDIT._stmt.run).toHaveBeenCalledTimes(1);
  expect(env.DB_AUDIT._stmt.bind.mock.calls[1][5]).toBe("enr-2");
});

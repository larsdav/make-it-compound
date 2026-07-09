/**
 * Tests for runCoachDirectoryNudgeCron (src/workers/cron/coach-directory-nudge.ts)
 * — the monthly struggling-user → coach-directory email (≤1 per 6 months per
 * user).
 *
 * Guarantees:
 *   • the over-budget judgment NEVER recomputes spend — it counts the
 *     deterministic `budget-over-…-YYYY-MM` / type='budget_threshold_over'
 *     rows the envelope-math pipeline (lib/budget/threshold-alerts.ts)
 *     already wrote to compound-notifs, requiring one in EVERY one of the
 *     last 3 COMPLETED months (consecutive by construction)
 *   • the core-side filter drops anyone with a coach_connections row in ANY
 *     status except 'removed', coaches/admins (also the founder), users
 *     without a granting sub, deletion-scheduled and unsubscribed users
 *   • ≤1 per 6 months: the notification_log dedup is a sent_at WINDOW
 *     (COACH_DIRECTORY_NUDGE_RESEND_DAYS), not once-ever
 *   • the batch cap stops the run at COACH_DIRECTORY_NUDGE_BATCH_CAP sends
 *   • a per-user failure neither aborts the run nor writes the dedup row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import {
  runCoachDirectoryNudgeCron,
  completedMonths,
  COACH_DIRECTORY_NUDGE_BATCH_CAP,
} from "@/src/workers/cron/coach-directory-nudge";
import {
  COACH_DIRECTORY_NUDGE_MONTHS,
  COACH_DIRECTORY_NUDGE_RESEND_DAYS,
  COACH_DIRECTORY_NUDGE_SUBJECT,
} from "@/lib/email/templates/coach-directory-nudge";

function withOverBudgetUsers(env: ReturnType<typeof createMockEnv>, ids: string[]) {
  env.DB_NOTIFS._stmt.all
    .mockResolvedValueOnce({ results: ids.map((user_id) => ({ user_id })), meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
}

function withEligible(
  env: ReturnType<typeof createMockEnv>,
  rows: { user_id: string; full_name: string | null }[],
) {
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

describe("completedMonths", () => {
  it("returns the last n COMPLETED months (never the current one)", () => {
    expect(completedMonths(new Date("2026-07-03T09:00:00.000Z"), 3)).toEqual([
      "2026-06", "2026-05", "2026-04",
    ]);
  });

  it("crosses the year boundary", () => {
    expect(completedMonths(new Date("2026-01-03T09:00:00.000Z"), 3)).toEqual([
      "2025-12", "2025-11", "2025-10",
    ]);
  });
});

it("counts the PRECOMPUTED threshold-alert history, requiring every one of the last 3 completed months", async () => {
  jest.useFakeTimers({ now: new Date("2026-07-03T09:00:00.000Z") });
  const env = createMockEnv();

  await runCoachDirectoryNudgeCron(env as never);

  // The judgment reads compound-notifs' deterministic alert ids — the rows
  // checkBudgetThresholds wrote with the budget page's envelope math — never
  // a bespoke spend query (no transactions/budgets table appears anywhere).
  const sql = env.DB_NOTIFS.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("FROM notifications");
  expect(sql).toContain("type = 'budget_threshold_over'");
  expect(sql).toContain("id LIKE 'budget-over-%'");
  expect(sql).toContain("GROUP BY user_id");
  expect(sql).toContain("HAVING COUNT(DISTINCT substr(id, -7)) = ?");
  expect(sql).toContain("user_id > ?"); // keyset pagination
  expect(sql).not.toMatch(/transactions|budgets|amount_cents/);

  // Binds: the 3 consecutive completed months, cursor, month count, page.
  const binds = env.DB_NOTIFS._stmt.bind.mock.calls[0];
  expect(binds.slice(0, 3)).toEqual(["2026-06", "2026-05", "2026-04"]);
  expect(binds[4]).toBe(COACH_DIRECTORY_NUDGE_MONTHS);
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("core-side filter excludes coach-connected users (any status but removed), coaches/admins, lapsed subs", async () => {
  const env = createMockEnv();
  withOverBudgetUsers(env, ["user-1"]);
  withEligible(env, []); // everyone filtered out

  await runCoachDirectoryNudgeCron(env as never);

  const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  // Any coach relationship except 'removed' (pending OR active) excludes.
  expect(sql).toMatch(
    /NOT EXISTS \(\s*SELECT 1 FROM coach_connections cc\s*WHERE cc\.customer_id = p\.id AND cc\.status != 'removed'\s*\)/,
  );
  // Coaches + admins out — the role clause also covers the founder-admin.
  expect(sql).toContain("p.role NOT IN ('coach','admin')");
  expect(sql).toContain("p.deletion_scheduled_at IS NULL");
  expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
  // The CTA is an in-app directory — requires a granting sub.
  expect(sql).toMatch(
    /EXISTS \(\s*SELECT 1 FROM subscriptions s\s*WHERE s\.user_id = p\.id AND s\.status IN \('active','trialing'\)\s*\)/,
  );
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("enqueues coach_directory_nudge (no amounts in the payload) and writes the dedup row after the enqueue", async () => {
  const env = createMockEnv();
  withOverBudgetUsers(env, ["user-1"]);
  withEligible(env, [{ user_id: "user-1", full_name: "Sam Jones" }]);

  await runCoachDirectoryNudgeCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  // EXACTLY these fields — the tone contract forbids categories/amounts, so
  // the payload cannot even carry them.
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
    type:      "coach_directory_nudge",
    userId:    "user-1",
    firstName: "Sam",
  });

  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  // DB_CORE bind calls: [0] eligibility IN-filter, [1] sentWithinWindow,
  // [2] the dedup INSERT.
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[2];
  expect(insertArgs[1]).toBe("user-1");
  expect(insertArgs[3]).toBe(`coach_directory_nudge:${COACH_DIRECTORY_NUDGE_SUBJECT}`);
});

it("skips a user nudged within the last 6 months (window dedup, not once-ever)", async () => {
  jest.useFakeTimers({ now: new Date("2026-07-03T09:00:00.000Z") });
  const env = createMockEnv();
  withOverBudgetUsers(env, ["user-1"]);
  withEligible(env, [{ user_id: "user-1", full_name: "Sam Jones" }]);
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runCoachDirectoryNudgeCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  // The dedup lookup is WINDOWED on sent_at — binds the 183-day cutoff.
  const dedupSql = env.DB_CORE.prepare.mock.calls[1][0] as string;
  expect(dedupSql).toContain("email_subject LIKE 'coach_directory_nudge:%'");
  expect(dedupSql).toContain("sent_at > ?");
  const [, windowStart] = env.DB_CORE._stmt.bind.mock.calls[1];
  expect(windowStart).toBe(
    new Date(Date.now() - COACH_DIRECTORY_NUDGE_RESEND_DAYS * 86_400_000).toISOString(),
  );
});

it("stops at the batch cap with the remainder left for next month", async () => {
  const env = createMockEnv();
  const page1 = Array.from({ length: 200 }, (_, i) => `user-${String(i).padStart(3, "0")}`);
  // Full first page (== PAGE) → the cron fetches a second page.
  env.DB_NOTIFS._stmt.all
    .mockResolvedValueOnce({ results: page1.map((user_id) => ({ user_id })), meta: {}, success: true })
    .mockResolvedValueOnce({ results: [{ user_id: "user-200" }], meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
  env.DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: page1.map((user_id) => ({ user_id, full_name: "A B" })), meta: {}, success: true })
    .mockResolvedValueOnce({ results: [{ user_id: "user-200", full_name: "A B" }], meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });

  await runCoachDirectoryNudgeCron(env as never);

  expect(COACH_DIRECTORY_NUDGE_BATCH_CAP).toBe(200);
  // Exactly cap sends — user-200 (the 201st) waits for next month's run.
  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(COACH_DIRECTORY_NUDGE_BATCH_CAP);
});

it("a failed enqueue neither writes that user's dedup row nor aborts the run", async () => {
  const env = createMockEnv();
  withOverBudgetUsers(env, ["user-1", "user-2"]);
  withEligible(env, [
    { user_id: "user-1", full_name: "Ann A" },
    { user_id: "user-2", full_name: "Bob B" },
  ]);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runCoachDirectoryNudgeCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (user-2); user-1 retries next month.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  expect(env.DB_CORE._stmt.bind.mock.calls.at(-1)![1]).toBe("user-2");
});

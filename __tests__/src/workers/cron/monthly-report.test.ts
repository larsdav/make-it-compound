/**
 * reportOneUser email crash-recovery (audit 2026-07-01 WORK-2).
 *
 * The R2 JSON object is the idempotency key for the BUILD, but the email
 * enqueue happens after the put — a crash/eviction between the two used to
 * hit the `existing → return` branch on every retry and permanently suppress
 * that user's report email. The `existing` branch now checks notification_log
 * (stamped alongside the enqueue) and re-enqueues when the send is missing.
 */

import { reportOneUser } from "@/src/workers/cron/monthly-report";
import { monthlyReportSchema, reportKey, type MonthlyReport } from "@/lib/reports/monthly";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MONTH = "2026-05"; // label "May 2026"

// Complete, structurally-valid report (matches monthlyReportSchema — the
// recovery branch schema-parses the stored JSON before re-enqueueing).
const REPORT: MonthlyReport = {
  month: MONTH,
  label: "May 2026",
  headline: "A solid month.",
  totalIncomeCents: 500000,
  totalSpentCents: 320000,
  totalSavedCents: 180000,
  safeToSpendCents: 120000,
  topCategories: [
    { name: "Groceries", spentCents: 60000, budgetedCents: 55000, deltaCents: 5000 },
  ],
  biggestWin: { title: "7-day no-spend streak", narrative: "Nice work." },
  goalProgress: [
    { title: "Emergency fund", currentCents: 300000, targetCents: 1000000, percent: 30 },
  ],
  healthScore: 72,
  prevHealthScore: 68,
  coachInsight: "Dining came in under budget.",
  nextMonthPreview: "Two bills land early next month.",
  generatedAt: "2026-06-01T00:00:00.000Z",
  method: null,
  methodName: null,
  methodSummary: null,
  showBudgetComparison: true,
};

interface Call { sql: string; bindings: unknown[] }

/** D1 mock that routes .first() results by SQL substring and records every
 *  executed statement (sql + bindings) for assertions. */
function makeDb() {
  const calls: Call[] = [];
  const firstBySql: Array<[substr: string, value: unknown]> = [];
  const prepare = jest.fn((sql: string) => {
    const call: Call = { sql, bindings: [] };
    const stmt: { bind: jest.Mock; first: jest.Mock; run: jest.Mock; all: jest.Mock } = {
      bind: jest.fn((...args: unknown[]) => { call.bindings = args; return stmt; }),
      first: jest.fn(async () => {
        calls.push(call);
        const hit = firstBySql.find(([s]) => sql.includes(s));
        // Route an Error value to a throw — lets tests simulate a failing
        // lookup (e.g. the best-effort referral-code resolution).
        if (hit && hit[1] instanceof Error) throw hit[1];
        return hit ? hit[1] : null;
      }),
      run: jest.fn(async () => { calls.push(call); return { success: true, meta: { changes: 1 } }; }),
      all: jest.fn(async () => { calls.push(call); return { results: [], success: true, meta: {} }; }),
    };
    return stmt;
  });
  return { prepare, calls, firstBySql };
}

function makeEnv(opts: {
  prefs: { full_name: string | null; enabled: number; inapp_enabled: number };
  emailLogged: boolean;
}) {
  const core = makeDb();
  const notifs = makeDb();
  core.firstBySql.push(["FROM profiles p", opts.prefs]);
  // isRecentlyActive → no row (inactive) so the PDF backfill path stays quiet.
  core.firstBySql.push(["FROM active_sessions", null]);
  if (opts.emailLogged) {
    core.firstBySql.push(["FROM notification_log", { hit: 1 }]);
  }

  const r2 = {
    // The JSON object exists (a prior run built it); no other objects.
    head: jest.fn(async (key: string) => (key === reportKey(USER, MONTH) ? { key } : null)),
    get: jest.fn(async () => ({ json: async () => REPORT })),
    put: jest.fn(),
  };
  const emailQueue = { send: jest.fn(), sendBatch: jest.fn() };

  const env = {
    DB_CORE: core,
    DB_LEDGER: makeDb(),
    DB_SESSIONS: makeDb(),
    DB_NOTIFS: notifs,
    AI: { run: jest.fn() },
    R2: r2,
    EMAIL_QUEUE: emailQueue,
  } as unknown as Parameters<typeof reportOneUser>[2];

  return { env, core, notifs, r2, emailQueue };
}

beforeAll(() => {
  // signUnsubToken HMACs with this (fallback key).
  process.env.DATA_ENCRYPTION_KEY = "0".repeat(64);
});

it("fixture is schema-valid (recovery re-enqueue depends on a clean parse)", () => {
  expect(monthlyReportSchema.safeParse(REPORT).success).toBe(true);
});

it("re-enqueues the email when the JSON exists but no send was logged", async () => {
  const { env, core, notifs, r2, emailQueue } = makeEnv({
    prefs: { full_name: "Sam Doe", enabled: 1, inapp_enabled: 1 },
    emailLogged: false,
  });

  await reportOneUser(USER, MONTH, env);

  // Dedup check bound to the derived month label — the exact string the
  // enqueue path stamps into notification_log.
  const dedup = core.calls.find((c) => c.sql.includes("FROM notification_log"));
  expect(dedup).toBeDefined();
  expect(dedup!.bindings).toEqual([USER, "Monthly report: May 2026"]);

  // Stored JSON was read back and the email enqueued from it.
  expect(r2.get).toHaveBeenCalledTimes(1);
  expect(emailQueue.send).toHaveBeenCalledTimes(1);
  expect(emailQueue.send).toHaveBeenCalledWith(expect.objectContaining({
    type: "monthly_report",
    userId: USER,
    firstName: "Sam",
    month: MONTH,
    subject: "May 2026 — your Compound month in numbers",
  }));

  // notification_log stamped so the NEXT retry dedups.
  const logInsert = core.calls.find((c) => c.sql.includes("INSERT INTO notification_log"));
  expect(logInsert).toBeDefined();
  expect(logInsert!.bindings[1]).toBe(USER);
  expect(logInsert!.bindings[3]).toBe("Monthly report: May 2026");

  // The bell (suppressed by the same crash window) is re-attempted — it's
  // INSERT OR IGNORE on a deterministic id, so this is always safe.
  const bell = notifs.calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"));
  expect(bell).toBeDefined();
  expect(bell!.bindings[0]).toBe(`monthly_report_${USER}_${MONTH}`);

  // No rebuild: nothing written back to R2.
  expect(r2.put).not.toHaveBeenCalled();
});

it("does not re-enqueue when the month's send is already logged", async () => {
  const { env, r2, emailQueue, core } = makeEnv({
    prefs: { full_name: "Sam Doe", enabled: 1, inapp_enabled: 1 },
    emailLogged: true,
  });

  await reportOneUser(USER, MONTH, env);

  expect(emailQueue.send).not.toHaveBeenCalled();
  expect(r2.get).not.toHaveBeenCalled(); // cheap dedup short-circuits the R2 read
  expect(core.calls.some((c) => c.sql.includes("INSERT INTO notification_log"))).toBe(false);
});

it("does not enqueue on retry when the email pref is muted", async () => {
  const { env, r2, emailQueue, core } = makeEnv({
    prefs: { full_name: "Sam Doe", enabled: 0, inapp_enabled: 1 },
    emailLogged: false,
  });

  await reportOneUser(USER, MONTH, env);

  expect(emailQueue.send).not.toHaveBeenCalled();
  expect(r2.get).not.toHaveBeenCalled();
  // Muted users never even pay the dedup lookup.
  expect(core.calls.some((c) => c.sql.includes("FROM notification_log"))).toBe(false);
});

/**
 * Referral nudge (growth WS-9 email surfacing): enqueueReportEmail carries the
 * sender's referral code ONLY for an eligible user (own active/trialing
 * consumer sub — getReferralCodeForEmail), and any referral failure leaves
 * the send untouched.
 */
describe("referral block in the report email", () => {
  it("includes the referral code for a user with an active sub", async () => {
    const { env, core, emailQueue } = makeEnv({
      prefs: { full_name: "Sam Doe", enabled: 1, inapp_enabled: 1 },
      emailLogged: false,
    });
    core.firstBySql.push(["FROM subscriptions", { eligible: 1 }]);
    core.firstBySql.push(["FROM referral_codes", { code: "ABCDE234" }]);

    await reportOneUser(USER, MONTH, env);

    expect(emailQueue.send).toHaveBeenCalledTimes(1);
    expect(emailQueue.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "monthly_report", referralCode: "ABCDE234" }),
    );
  });

  it("omits the referral code when the user has no active/trialing sub", async () => {
    const { env, emailQueue } = makeEnv({
      prefs: { full_name: "Sam Doe", enabled: 1, inapp_enabled: 1 },
      emailLogged: false,
    });
    // No "FROM subscriptions" route → eligibility lookup returns null.

    await reportOneUser(USER, MONTH, env);

    expect(emailQueue.send).toHaveBeenCalledTimes(1);
    const msg = emailQueue.send.mock.calls[0][0] as Record<string, unknown>;
    expect("referralCode" in msg).toBe(false);
  });

  it("still enqueues (without the block) when the referral lookup throws", async () => {
    const { env, core, emailQueue } = makeEnv({
      prefs: { full_name: "Sam Doe", enabled: 1, inapp_enabled: 1 },
      emailLogged: false,
    });
    core.firstBySql.push(["FROM subscriptions", { eligible: 1 }]);
    core.firstBySql.push(["FROM referral_codes", new Error("d1 down")]);

    await reportOneUser(USER, MONTH, env);

    expect(emailQueue.send).toHaveBeenCalledTimes(1);
    const msg = emailQueue.send.mock.calls[0][0] as Record<string, unknown>;
    expect(msg).toMatchObject({ type: "monthly_report", userId: USER });
    expect("referralCode" in msg).toBe(false);
  });

  it("queue-consumer renders the block from msg.referralCode (source guard — renderEmail isn't exported)", () => {
    const { readFileSync } = jest.requireActual<typeof import("fs")>("fs");
    const { join } = jest.requireActual<typeof import("path")>("path");
    const s = readFileSync(join(process.cwd(), "src/workers/queue-consumer.ts"), "utf8");
    const reportCase = s.slice(s.indexOf('case "monthly_report"'), s.indexOf('case "winback"'));
    expect(reportCase).toContain("referralBlock(msg.referralCode");
    expect(s).toContain("/r/${encodeURIComponent(code)}");
  });
});

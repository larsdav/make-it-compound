/**
 * Tests for winOneUser (src/workers/cron/wins.ts) — the per-user unit the
 * weekly-win fanout consumer runs.
 *
 * Key guarantee under fan-out: idempotency. The weekly_wins row is the dedup
 * key (ON CONFLICT DO NOTHING); the email only fires when THIS run inserted the
 * row, so a queue retry never double-celebrates.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockDetectWin = jest.fn<Promise<any>, any[]>();
jest.mock("@/lib/wins/detector", () => ({
  detectWin:        (...a: any[]) => mockDetectWin(...a),
  mondayOfThisWeek: () => "2026-06-01",
}));
jest.mock("@/lib/unsub-token", () => ({
  signUnsubToken: jest.fn(async () => "unsub-tok"),
}));

import { winOneUser } from "@/src/workers/cron/wins";

const WIN = { winType: "streak", winTitle: "3-week streak", winNarrative: "Nice." };

function makeEnv() {
  const env = createMockEnv();
  // batch() is used for the email_sent_at + log write.
  (env.DB_CORE as any).batch = jest.fn().mockResolvedValue([]);
  return env;
}

beforeEach(() => jest.clearAllMocks());

it("does nothing when there is no win", async () => {
  const env = makeEnv();
  mockDetectWin.mockResolvedValue(null);
  await winOneUser("u1", "2026-06-01", env as any);
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("emails when the win row is newly inserted and wins are enabled", async () => {
  const env = makeEnv();
  mockDetectWin.mockResolvedValue(WIN);
  // INSERT … the win row: this run created it.
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_CORE._stmt.first.mockResolvedValue({ full_name: "Dana Lee", wins_enabled: 1 });

  await winOneUser("u1", "2026-06-01", env as any);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
  const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0][0];
  expect(msg).toMatchObject({ type: "win_of_week", userId: "u1", firstName: "Dana" });
});

it("does NOT re-send when the win row already existed (queue retry)", async () => {
  const env = makeEnv();
  mockDetectWin.mockResolvedValue(WIN);
  // ON CONFLICT DO NOTHING → 0 changes: a prior run already celebrated.
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });

  await winOneUser("u1", "2026-06-01", env as any);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("persists the win row but skips the email when the user opted out", async () => {
  const env = makeEnv();
  mockDetectWin.mockResolvedValue(WIN);
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_CORE._stmt.first.mockResolvedValue({ full_name: "Dana Lee", wins_enabled: 0 });

  await winOneUser("u1", "2026-06-01", env as any);

  expect(env.DB_CORE._stmt.run).toHaveBeenCalled(); // row inserted
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled(); // but no email
});

/**
 * Referral nudge (growth WS-9 email surfacing): the enqueue carries the
 * sender's referral code ONLY for an eligible user (own active/trialing
 * consumer sub — getReferralCodeForEmail), and any referral failure leaves
 * the send untouched.
 */
describe("referral block in the win email", () => {
  /** SQL-substring-routed env: first() answers per query so the profile,
   *  subscription-eligibility, and referral_codes lookups can each be shaped. */
  function routedEnv(routes: Array<[substr: string, value: unknown | (() => unknown)]>) {
    const env = makeEnv();
    (env.DB_CORE.prepare as jest.Mock).mockImplementation((sql: string) => {
      const stmt: any = {
        bind: jest.fn(() => stmt),
        first: jest.fn(async () => {
          const hit = routes.find(([s]) => sql.includes(s));
          if (!hit) return null;
          return typeof hit[1] === "function" ? (hit[1] as () => unknown)() : hit[1];
        }),
        run: jest.fn(async () => ({ success: true, meta: { changes: 1 } })),
        all: jest.fn(async () => ({ results: [], success: true, meta: {} })),
      };
      return stmt;
    });
    return env;
  }

  it("includes the referral code for a user with an active sub", async () => {
    const env = routedEnv([
      ["FROM profiles",       { full_name: "Dana Lee", wins_enabled: 1 }],
      ["FROM subscriptions",  { eligible: 1 }],
      ["FROM referral_codes", { code: "ABCDE234" }],
    ]);
    mockDetectWin.mockResolvedValue(WIN);

    await winOneUser("u1", "2026-06-01", env as any);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0][0];
    expect(msg.referralCode).toBe("ABCDE234");
  });

  it("omits the referral code when the user has no active/trialing sub", async () => {
    const env = routedEnv([
      ["FROM profiles",       { full_name: "Dana Lee", wins_enabled: 1 }],
      // no "FROM subscriptions" route → eligibility lookup returns null
      ["FROM referral_codes", { code: "ABCDE234" }],
    ]);
    mockDetectWin.mockResolvedValue(WIN);

    await winOneUser("u1", "2026-06-01", env as any);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0][0];
    expect("referralCode" in msg).toBe(false);
  });

  it("still sends (without the block) when the referral lookup throws", async () => {
    const env = routedEnv([
      ["FROM profiles",       { full_name: "Dana Lee", wins_enabled: 1 }],
      ["FROM subscriptions",  () => { throw new Error("d1 down"); }],
    ]);
    mockDetectWin.mockResolvedValue(WIN);

    await winOneUser("u1", "2026-06-01", env as any);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0][0];
    expect(msg).toMatchObject({ type: "win_of_week", userId: "u1" });
    expect("referralCode" in msg).toBe(false);
  });

  it("queue-consumer renders the block from msg.referralCode (source guard — renderEmail isn't exported)", () => {
    const { readFileSync } = jest.requireActual<typeof import("fs")>("fs");
    const { join } = jest.requireActual<typeof import("path")>("path");
    const s = readFileSync(join(process.cwd(), "src/workers/queue-consumer.ts"), "utf8");
    const winCase = s.slice(s.indexOf('case "win_of_week"'), s.indexOf('case "monthly_report"'));
    expect(winCase).toContain("referralBlock(msg.referralCode");
    // The block links the user's real share link (/r/<code>), same helper both emails use.
    expect(s).toContain("/r/${encodeURIComponent(code)}");
  });
});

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

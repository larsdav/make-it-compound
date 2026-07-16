/**
 * Producer/consumer split for the winback day-7 AI observation (2026-07-16
 * Workers-AI cost fix).
 *
 * BEFORE: `sendStage`'s day-7 branch called `generateDay7Observation` (a
 * real `env.AI.run` call) BEFORE enqueueing to EMAIL_QUEUE. `sendQueuedEmail`
 * in queue-consumer.ts only later runs the dev-outbound suppression, Resend
 * plan-limit stop, bounce/complaint suppression, and per-recipient daily cap
 * — any of which can still drop the send, so a suppressed recipient cost a
 * discarded model call.
 *
 * AFTER: the producer only flags `pendingObservation` on the enqueued
 * message (still gated on the AI opt-out flag, so an opted-out user's data
 * never risks entering a prompt at all). The model call itself happens in
 * queue-consumer.ts's `winback` render case, AFTER the gates above.
 *
 * This file pins the PRODUCER side: `runWinbackCron` must never call
 * env.AI, and the enqueued day-7 message must carry `pendingObservation`
 * instead of a pre-generated `observation`. Render-time generation (both the
 * new shape and legacy-shape compatibility) is pinned in
 * __tests__/src/workers/queue-consumer-render-ai-deferral.test.ts.
 */

import { runWinbackCron, type WinbackEnv } from "@/src/workers/cron/winback";
import { mockD1Database, mockQueue, mockAI, mockKVNamespace } from "../../../../__mocks__/cfEnvMock";

// The push complement is unrelated to this fix and would otherwise need its
// own DB/token plumbing — no-op it so only EMAIL_QUEUE/DB_CORE/AI matter here.
jest.mock("@/lib/notifications/push", () => ({
  dispatchPushIfTokens: jest.fn().mockResolvedValue(undefined),
}));

interface CandidateRow {
  user_id: string;
  full_name: string | null;
  last_active_method: string | null;
  ai_opt_out: number;
}

function candidate(overrides: Partial<CandidateRow> = {}): CandidateRow {
  return {
    user_id: "user-1",
    full_name: "Jane Doe",
    last_active_method: null,
    ai_opt_out: 0,
    ...overrides,
  };
}

/**
 * `runWinbackCron` fires all three stages (day_1, day_7, day_30) concurrently
 * via Promise.all, each calling `pickCandidates` as its first await — so the
 * three initial `.all()` calls land in that fixed order (day_1, day_7,
 * day_30) before any candidate-loop code runs. Passing at most one candidate
 * total (across all three stages) keeps everything after that point fully
 * serialized, so a shared D1 mock stays deterministic without racing.
 */
function buildEnv(byStage: { day_1?: CandidateRow[]; day_7?: CandidateRow[]; day_30?: CandidateRow[] }): WinbackEnv {
  const DB_CORE = mockD1Database();
  DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: byStage.day_1 ?? [], meta: {}, success: true })
    .mockResolvedValueOnce({ results: byStage.day_7 ?? [], meta: {}, success: true })
    .mockResolvedValueOnce({ results: byStage.day_30 ?? [], meta: {}, success: true });
  // alreadySent: nothing has been sent yet.
  DB_CORE._stmt.first.mockResolvedValue(null);

  return {
    DB_CORE:     DB_CORE as unknown as WinbackEnv["DB_CORE"],
    EMAIL_QUEUE: mockQueue() as unknown as WinbackEnv["EMAIL_QUEUE"],
    AI:          mockAI() as unknown as WinbackEnv["AI"],
    KV_CACHE:    mockKVNamespace() as unknown as WinbackEnv["KV_CACHE"],
  } as WinbackEnv;
}

beforeEach(() => jest.clearAllMocks());

describe("runWinbackCron — day-7 AI observation moved to render time (2026-07-16)", () => {
  it("flags pendingObservation instead of generating the observation, and never calls env.AI", async () => {
    const env = buildEnv({ day_7: [candidate({ ai_opt_out: 0 })] });

    await runWinbackCron(env);

    expect(env.AI.run).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
    expect(msg.type).toBe("winback");
    expect(msg.stage).toBe("day_7");
    expect(msg.pendingObservation).toBe(true);
    expect(msg).not.toHaveProperty("observation");
  });

  it("does not flag pendingObservation for an AI-opted-out day-7 candidate, and never calls env.AI", async () => {
    const env = buildEnv({ day_7: [candidate({ ai_opt_out: 1 })] });

    await runWinbackCron(env);

    expect(env.AI.run).not.toHaveBeenCalled();
    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
    expect(msg.pendingObservation).toBeUndefined();
    expect(msg).not.toHaveProperty("observation");
  });

  it("never flags pendingObservation for a day-1 candidate", async () => {
    const env = buildEnv({ day_1: [candidate({ ai_opt_out: 0 })] });

    await runWinbackCron(env);

    expect(env.AI.run).not.toHaveBeenCalled();
    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
    expect(msg.stage).toBe("day_1");
    expect(msg.pendingObservation).toBeUndefined();
  });
});

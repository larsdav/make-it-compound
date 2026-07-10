/**
 * @jest-environment node
 *
 * Runs in the plain Node test environment, not the repo default
 * jest-environment-jsdom: putGzippedNdjson (every archiver in daily.ts)
 * pipes a Response body through CompressionStream. Neither jsdom's nor
 * jest-fetch-mock's Response shim (globally installed by jest.setup.ts's
 * `fetchMock.enableMocks()`, which runs before this file regardless of
 * testEnvironment) implements a real streamable `.body`
 * (`body.pipeThrough is not a function`) — undici's DOES, so this file
 * restores the real Response for its own scope only (each Jest test file
 * gets an isolated global object, so this can't leak into other files).
 */
import { Response as UndiciResponse } from "undici";
const originalResponse = globalThis.Response;
beforeAll(() => {
  (globalThis as unknown as { Response: unknown }).Response = UndiciResponse;
});
afterAll(() => {
  (globalThis as unknown as { Response: unknown }).Response = originalResponse;
});

/**
 * Tests for the 2026-07-10 perf-audit fixes to src/workers/cron/daily.ts's
 * cold-archive sweep (runDailyArchiveCron, split out of the 02:00
 * runDailyCron) and the coach-activation-reminder producer:
 *
 *   • archiveOldAuditLogs's three sequential loops (audit_log,
 *     webhook_events, email_events) now share ONE 40-iteration budget per
 *     run instead of independent 50+20+20 caps — this test forces every
 *     loop to see a full 1000-row page forever and asserts the COMBINED
 *     SELECT count across all three never exceeds the shared budget.
 *   • archiveCancelledCoachSessionNotes now has a GLOBAL 20-batch budget
 *     across ALL coaches instead of 20 batches PER coach (multiplicative,
 *     unbounded overall) — this test seeds several coaches each with an
 *     "infinite" note backlog and asserts the total session_notes SELECT
 *     count across every coach never exceeds the shared budget.
 *   • notifyCoachesWithoutSubscription no longer pre-filters candidates with
 *     a per-row KV.get before enqueueing (redundant — the fanout consumer
 *     re-checks the same marker under its own KV write).
 */

import { createMockEnv, mockR2 } from "../../../../__mocks__/cfEnvMock";
import { runDailyArchiveCron, runDailyCron } from "@/src/workers/cron/daily";

jest.mock("@/lib/audit-core", () => ({
  insertAuditRowWithEnv: jest.fn().mockResolvedValue(undefined),
}));

/** Bare env with a private R2 bucket bound (archiveOldAuditLogs /
 *  archiveCancelledCoachSessionNotes both write through requirePrivateR2,
 *  which throws when R2_PRIVATE is unbound). All D1 tables default to
 *  empty results unless a test overrides them. */
function baseEnv() {
  const env = createMockEnv();
  return { ...env, R2_PRIVATE: mockR2() } as unknown as Parameters<typeof runDailyArchiveCron>[0];
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("archiveOldAuditLogs — shared iteration budget across audit_log/webhook_events/email_events", () => {
  it("never issues more than 40 SELECTs total across the three loops, even with an unbounded backlog in each", async () => {
    const env = baseEnv();
    const auditDb = env.DB_AUDIT as unknown as ReturnType<typeof createMockEnv>["DB_AUDIT"];

    // Every SELECT on DB_AUDIT (all three loops query this DB) returns a
    // FULL 1000-row page forever — an infinite backlog in every loop.
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ id: `row-${i}`, created_at: "2020-01-01T00:00:00Z" }));
    (auditDb._stmt.all as jest.Mock).mockImplementation(async () => ({
      results: fullPage, meta: {}, success: true,
    }));
    // The "flag stale webhook_events" UPDATE (a single statement, not part
    // of the three loops) — keep it a harmless no-op.
    (auditDb._stmt.run as jest.Mock).mockResolvedValue({ success: true, meta: { changes: 0 } });

    await runDailyArchiveCron(env);

    // Count SELECTs (the three archived-row queries) vs the single UPDATE.
    const selectCalls = (auditDb.prepare as jest.Mock).mock.calls.filter((c) =>
      String(c[0]).trim().startsWith("SELECT"),
    );
    expect(selectCalls.length).toBeLessThanOrEqual(40);
    // And it actually USED the full budget (proves the shared cap, not one
    // of the old independent per-loop caps, is what stopped it — the old
    // per-loop caps were 50/20/20, so a真 shared-budget implementation stops
    // at exactly 40, well short of any individual loop's old ceiling).
    expect(selectCalls.length).toBe(40);
  });

  it("stops well short of the OLD independent caps (50 audit_log + 20 webhook_events + 20 email_events = 90)", async () => {
    const env = baseEnv();
    const auditDb = env.DB_AUDIT as unknown as ReturnType<typeof createMockEnv>["DB_AUDIT"];
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ id: `row-${i}` }));
    (auditDb._stmt.all as jest.Mock).mockImplementation(async () => ({
      results: fullPage, meta: {}, success: true,
    }));

    await runDailyArchiveCron(env);

    const selectCalls = (auditDb.prepare as jest.Mock).mock.calls.filter((c) =>
      String(c[0]).trim().startsWith("SELECT"),
    );
    expect(selectCalls.length).toBeLessThan(90);
  });
});

describe("archiveCancelledCoachSessionNotes — global batch budget across ALL coaches", () => {
  it("never issues more than 20 session_notes SELECTs total across every coach, even with an infinite backlog per coach", async () => {
    const env = baseEnv();
    const coreDb = env.DB_CORE as unknown as ReturnType<typeof createMockEnv>["DB_CORE"];
    const sessionsDb = env.DB_SESSIONS as unknown as ReturnType<typeof createMockEnv>["DB_SESSIONS"];

    // Five cancelled coaches...
    (coreDb.prepare as jest.Mock).mockImplementation((sql: string) => {
      if (sql.includes("coach_subscriptions")) {
        return {
          bind: () => ({
            all: async () => ({
              results: [1, 2, 3, 4, 5].map((n) => ({ coach_id: `coach-${n}` })),
              meta: {}, success: true,
            }),
          }),
        };
      }
      return coreDb._stmt;
    });
    // ...each with a bottomless session_notes backlog (every page full).
    const fullNotesPage = Array.from({ length: 1000 }, (_, i) => ({
      id: `note-${i}`, coach_id: "x", client_id: "y", note: "enc", session_date: "2020-01-01",
      created_at: "2020-01-01T00:00:00Z", updated_at: "2020-01-01T00:00:00Z",
    }));
    (sessionsDb._stmt.all as jest.Mock).mockImplementation(async () => ({
      results: fullNotesPage, meta: {}, success: true,
    }));

    await runDailyArchiveCron(env);

    // "SELECT ... FROM session_notes" only — deleteByIdsChunked's
    // "DELETE FROM session_notes WHERE id IN (...)" also contains the
    // substring "FROM session_notes" and must NOT be counted here (it's a
    // separate, expected write per archived batch, not part of the budget).
    const notesSelectCalls = (sessionsDb.prepare as jest.Mock).mock.calls.filter((c) =>
      String(c[0]).trim().startsWith("SELECT"),
    );
    // Old behavior: 5 coaches × 20 batches/coach = 100. New: ≤20 total.
    expect(notesSelectCalls.length).toBeLessThanOrEqual(20);
    expect(notesSelectCalls.length).toBeGreaterThan(0);
  });
});

describe("notifyCoachesWithoutSubscription — no redundant per-row KV dedup pre-filter", () => {
  it("never calls KV_CACHE.get before enqueueing — the fanout consumer owns the dedup check", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [{ coach_id: "coach-1" }, { coach_id: "coach-2" }, { coach_id: "coach-3" }],
      meta: {}, success: true,
    });

    // Drive it via the full runDailyCron (02:00) batch, which includes
    // notifyCoachesWithoutSubscription among its ~16 tasks. Everything else
    // is left at the mock's empty-results default, so this isolates the one
    // behavior under test: no KV.get calls should originate from this task.
    await runDailyCron(env as unknown as Parameters<typeof runDailyCron>[0]);

    expect(env.KV_CACHE.get).not.toHaveBeenCalledWith(
      expect.stringMatching(/^coach:activation_reminder:/),
    );
    // It still enqueues all three candidates via the fanout queue.
    expect(env.FANOUT_QUEUE.sendBatch).toHaveBeenCalled();
    const allBodies = env.FANOUT_QUEUE.sendBatch.mock.calls
      .flatMap((c) => c[0] as Array<{ body: { kind: string; coachId?: string } }>)
      .map((m) => m.body)
      .filter((b) => b.kind === "coach_activation_reminder");
    expect(allBodies.map((b) => b.coachId).sort()).toEqual(["coach-1", "coach-2", "coach-3"]);
  });
});

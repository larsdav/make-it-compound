/**
 * Tests for src/workers/cron/meeting-cadence.ts — the hourly pre-session-
 * brief cron, split into a producer (`runMeetingCadenceCron`) and a per-row
 * fanout consumer (`sendCoachSessionBriefForCadence`) in the 2026-07-10 perf
 * audit. The old inline loop did ~7 subrequests/row (KV get, Supabase
 * getUserById, 2 D1 reads, a Resend fetch, KV put) capped at
 * MAX_BRIEFS_PER_RUN=200 — ~1,400 subrequests, over the consumer worker's
 * ~1,000/invocation ceiling.
 *
 * NOTIF-1 + KV-dedup invariants under test (now exercised against the
 * CONSUMER, sendCoachSessionBriefForCadence, since that's where the send
 * actually happens post-split):
 *   • On a deployed non-prod worker (env.ENVIRONMENT set ≠ "production") the
 *     Resend send is SUPPRESSED — no fetch to api.resend.com — but the row
 *     STILL stamps last_brief_sent_at, so the dev worker never emails real
 *     coaches and never retries the same row every hour.
 *   • ALLOW_DEV_OUTBOUND=true re-enables the send on the dev worker.
 *   • On production the email sends and the row stamps.
 *   • A transient Resend failure (non-ok) leaves last_brief_sent_at untouched
 *     so the row stays eligible for the next hourly scan.
 *   • The KV send-idempotency marker (2026-07-10) survives the move to a
 *     fanout consumer unchanged.
 */

import {
  runMeetingCadenceCron,
  sendCoachSessionBriefForCadence,
  type CadenceCronEnv,
} from "@/src/workers/cron/meeting-cadence";

jest.mock("@/lib/coach/session-brief", () => ({
  buildSessionBrief: jest.fn().mockResolvedValue({ generatedAt: "2026-07-01T00:00:00Z" }),
  renderBriefHtml:   jest.fn().mockReturnValue("<p>brief</p>"),
}));

jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: jest.fn(() => ({
    auth: {
      admin: {
        getUserById: jest.fn().mockResolvedValue({ data: { user: { email: "coach@example.com" } } }),
      },
    },
  })),
}));

type Call = { sql: string; bindings: unknown[] };

interface MockStmt {
  bind:  jest.Mock;
  all:   jest.Mock;
  run:   jest.Mock;
  first: jest.Mock;
}

function makeDb() {
  const calls: Call[] = [];
  let last: Call = { sql: "", bindings: [] };
  const stmt: MockStmt = {
    bind:  jest.fn(),
    all:   jest.fn().mockResolvedValue({ results: [], success: true, meta: {} }),
    run:   jest.fn().mockResolvedValue({ success: true, meta: { changes: 1 } }),
    first: jest.fn().mockResolvedValue(null),
  };
  stmt.bind.mockImplementation((...args: unknown[]) => {
    last.bindings = args;
    calls.push(last);
    return stmt;
  });
  const db = {
    prepare: jest.fn((sql: string) => { last = { sql, bindings: [] }; return stmt; }),
    _stmt: stmt,
  };
  return { db, calls };
}

function mockQueue() {
  return { send: jest.fn().mockResolvedValue(undefined), sendBatch: jest.fn().mockResolvedValue(undefined) };
}

const ROW = {
  id:                 "cad-1",
  coach_id:           "coach-1",
  client_id:          "client-1",
  next_session_at:    new Date(Date.now() + 4 * 3_600_000).toISOString(),
  last_brief_sent_at: null,
  cadence:            "weekly",
};

function makeEnv(over: Partial<CadenceCronEnv> = {}) {
  const sessions = makeDb();
  const core = makeDb();
  // Coach + client profile lookups share the statement mock; the same shape
  // satisfies both (client only reads full_name).
  core.db._stmt.first.mockResolvedValue({ full_name: "Coach Carter", preferred_timezone: "UTC" });
  const env = {
    DB_SESSIONS: sessions.db,
    DB_CORE:     core.db,
    RESEND_API_KEY: "re_test",
    NEXT_PUBLIC_SITE_URL: "https://test.example",
    FANOUT_QUEUE: mockQueue(),
    ...over,
  } as unknown as CadenceCronEnv;
  return { env, sessions, core };
}

function stampCall(calls: Call[]): Call | undefined {
  return calls.find((c) => c.sql.includes("SET last_brief_sent_at"));
}

let fetchMock: jest.Mock;
const originalFetch = global.fetch;
const ORIG_ALLOW_DEV_OUTBOUND = process.env.ALLOW_DEV_OUTBOUND;

beforeEach(() => {
  fetchMock = jest.fn().mockResolvedValue({ ok: true });
  global.fetch = fetchMock as unknown as typeof fetch;
  delete process.env.ALLOW_DEV_OUTBOUND;
});

afterAll(() => {
  global.fetch = originalFetch;
  if (ORIG_ALLOW_DEV_OUTBOUND === undefined) delete process.env.ALLOW_DEV_OUTBOUND;
  else process.env.ALLOW_DEV_OUTBOUND = ORIG_ALLOW_DEV_OUTBOUND;
});

describe("runMeetingCadenceCron — producer scan", () => {
  it("scans due, not-yet-briefed cadence rows and enqueues one coach_session_brief message per row", async () => {
    const { env, sessions } = makeEnv();
    sessions.db._stmt.all
      .mockResolvedValueOnce({ results: [{ id: "cad-1" }, { id: "cad-2" }], success: true, meta: {} })
      .mockResolvedValue({ results: [], success: true, meta: {} });

    await runMeetingCadenceCron(env);

    const sql = sessions.db.prepare.mock.calls[0]![0] as string;
    expect(sql).toContain("cadence != 'off'");
    expect(sql).toContain("next_session_at IS NOT NULL");
    expect(sql).toContain("last_brief_sent_at IS NULL");
    expect(sql).toContain("id > ?"); // keyset pagination

    expect(env.FANOUT_QUEUE!.sendBatch).toHaveBeenCalledTimes(1);
    const batch = (env.FANOUT_QUEUE!.sendBatch as jest.Mock).mock.calls[0][0] as Array<{ body: unknown }>;
    expect(batch.map((m) => m.body)).toEqual([
      { kind: "coach_session_brief", cadenceId: "cad-1" },
      { kind: "coach_session_brief", cadenceId: "cad-2" },
    ]);
    // No per-row work (no Resend fetch, no coach/client profile reads) ran
    // in the producer — that's entirely the consumer's job now.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs and no-ops when FANOUT_QUEUE is unbound", async () => {
    const { env, sessions } = makeEnv({ FANOUT_QUEUE: undefined });

    await runMeetingCadenceCron(env);

    expect(sessions.db.prepare).not.toHaveBeenCalled();
  });
});

describe("sendCoachSessionBriefForCadence — fanout consumer", () => {
  it("skips silently when the row was deleted since the scan", async () => {
    const { env, sessions } = makeEnv();
    sessions.db._stmt.first.mockResolvedValueOnce(null);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(stampCall(sessions.calls)).toBeUndefined();
  });

  it("skips silently when the cadence was turned off since the scan", async () => {
    const { env, sessions } = makeEnv();
    sessions.db._stmt.first.mockResolvedValueOnce({ ...ROW, cadence: "off" });

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(stampCall(sessions.calls)).toBeUndefined();
  });
});

describe("sendCoachSessionBriefForCadence outbound-messaging guard (NOTIF-1)", () => {
  it("suppresses the send on a deployed non-prod worker but STILL stamps last_brief_sent_at", async () => {
    const { env, sessions } = makeEnv({ ENVIRONMENT: "development" });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    // No Resend call from the dev worker — real coaches must never be emailed.
    expect(fetchMock).not.toHaveBeenCalled();
    // But the row is marked sent so the hourly cron doesn't retry forever.
    const stamp = stampCall(sessions.calls);
    expect(stamp).toBeDefined();
    expect(stamp!.bindings).toEqual(["cad-1"]);
  });

  it("ALLOW_DEV_OUTBOUND=true re-enables the send on the dev worker (escape hatch)", async () => {
    process.env.ALLOW_DEV_OUTBOUND = "true";
    const { env, sessions } = makeEnv({ ENVIRONMENT: "development" });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stampCall(sessions.calls)).toBeDefined();
  });

  it("sends via Resend and stamps on production", async () => {
    const { env, sessions } = makeEnv({ ENVIRONMENT: "production" });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe("https://api.resend.com/emails");
    expect(JSON.parse(init.body).to).toEqual(["coach@example.com"]);
    expect(stampCall(sessions.calls)).toBeDefined();
  });

  it("does NOT stamp on a transient Resend failure (prod) so the next hourly scan retries", async () => {
    fetchMock.mockResolvedValue({
      ok:     false,
      status: 500,
      json:   async () => ({ name: "internal_server_error", message: "boom" }),
    });
    const { env, sessions } = makeEnv({ ENVIRONMENT: "production" });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stampCall(sessions.calls)).toBeUndefined();
  });
});

/**
 * KV idempotency guard (2026-07-10) — a crash between the Resend send and the
 * D1 last_brief_sent_at UPDATE (or a fanout queue at-least-once retry of the
 * SAME message) would otherwise double-email the coach. Mirrors the queue
 * consumer's `email_sent:<idem>` marker convention; this cron sends via a
 * direct fetch outside that queue, so it carries its own marker.
 */
describe("sendCoachSessionBriefForCadence KV dedup guard (double-send hardening)", () => {
  function makeKv(stored: string | null = null) {
    return {
      get: jest.fn().mockResolvedValue(stored),
      put: jest.fn().mockResolvedValue(undefined),
    };
  }

  const expectedKey = `email_sent:meeting_cadence_brief:${ROW.id}:${ROW.next_session_at}`;

  it("skips the Resend send when the KV marker is already set, but still stamps last_brief_sent_at", async () => {
    const kv = makeKv("1"); // already sent, per a prior crashed run / queue retry
    const { env, sessions } = makeEnv({
      ENVIRONMENT: "production",
      KV_CACHE:    kv as unknown as CadenceCronEnv["KV_CACHE"],
    });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(kv.get).toHaveBeenCalledWith(expectedKey);
    expect(stampCall(sessions.calls)).toBeDefined();
  });

  it("writes the KV marker (48h TTL) after a successful send", async () => {
    const kv = makeKv(null);
    const { env, sessions } = makeEnv({
      ENVIRONMENT: "production",
      KV_CACHE:    kv as unknown as CadenceCronEnv["KV_CACHE"],
    });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(kv.put).toHaveBeenCalledWith(
      expectedKey,
      "1",
      expect.objectContaining({ expirationTtl: 60 * 60 * 48 }),
    );
    expect(stampCall(sessions.calls)).toBeDefined();
  });

  it("does NOT write the KV marker on a transient Resend failure — the next scan must still retry", async () => {
    fetchMock.mockResolvedValue({
      ok:     false,
      status: 500,
      json:   async () => ({ name: "internal_server_error", message: "boom" }),
    });
    const kv = makeKv(null);
    const { env, sessions } = makeEnv({
      ENVIRONMENT: "production",
      KV_CACHE:    kv as unknown as CadenceCronEnv["KV_CACHE"],
    });
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(kv.put).not.toHaveBeenCalled();
    expect(stampCall(sessions.calls)).toBeUndefined();
  });

  it("still sends normally when KV_CACHE is unbound — the guard is best-effort, not required", async () => {
    const { env, sessions } = makeEnv({ ENVIRONMENT: "production" }); // no KV_CACHE
    sessions.db._stmt.first.mockResolvedValueOnce(ROW);

    await sendCoachSessionBriefForCadence("cad-1", env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stampCall(sessions.calls)).toBeDefined();
  });
});

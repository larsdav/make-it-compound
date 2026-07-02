/**
 * Tests for the hourly pre-session-brief cron (src/workers/cron/meeting-cadence.ts).
 *
 * NOTIF-1 invariants under test:
 *   • On a deployed non-prod worker (env.ENVIRONMENT set ≠ "production") the
 *     Resend send is SUPPRESSED — no fetch to api.resend.com — but the row
 *     STILL stamps last_brief_sent_at, so the dev worker never emails real
 *     coaches and never retries the same row every hour.
 *   • ALLOW_DEV_OUTBOUND=true re-enables the send on the dev worker.
 *   • On production the email sends and the row stamps.
 *   • A transient Resend failure (non-ok) leaves last_brief_sent_at untouched
 *     so the next tick retries — the suppression guard must not break that.
 */

import { runMeetingCadenceCron, type CadenceCronEnv } from "@/src/workers/cron/meeting-cadence";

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

const ROW = {
  id:                 "cad-1",
  coach_id:           "coach-1",
  client_id:          "client-1",
  next_session_at:    new Date(Date.now() + 4 * 3_600_000).toISOString(),
  last_brief_sent_at: null,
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

describe("runMeetingCadenceCron outbound-messaging guard (NOTIF-1)", () => {
  it("suppresses the send on a deployed non-prod worker but STILL stamps last_brief_sent_at", async () => {
    const { env, sessions } = makeEnv({ ENVIRONMENT: "development" });
    sessions.db._stmt.all.mockResolvedValueOnce({ results: [ROW], success: true, meta: {} });

    await runMeetingCadenceCron(env);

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
    sessions.db._stmt.all.mockResolvedValueOnce({ results: [ROW], success: true, meta: {} });

    await runMeetingCadenceCron(env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stampCall(sessions.calls)).toBeDefined();
  });

  it("sends via Resend and stamps on production", async () => {
    const { env, sessions } = makeEnv({ ENVIRONMENT: "production" });
    sessions.db._stmt.all.mockResolvedValueOnce({ results: [ROW], success: true, meta: {} });

    await runMeetingCadenceCron(env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe("https://api.resend.com/emails");
    expect(JSON.parse(init.body).to).toEqual(["coach@example.com"]);
    expect(stampCall(sessions.calls)).toBeDefined();
  });

  it("does NOT stamp on a transient Resend failure (prod) so the next tick retries", async () => {
    fetchMock.mockResolvedValue({
      ok:     false,
      status: 500,
      json:   async () => ({ name: "internal_server_error", message: "boom" }),
    });
    const { env, sessions } = makeEnv({ ENVIRONMENT: "production" });
    sessions.db._stmt.all.mockResolvedValueOnce({ results: [ROW], success: true, meta: {} });

    await runMeetingCadenceCron(env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stampCall(sessions.calls)).toBeUndefined();
  });
});

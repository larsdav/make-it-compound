/**
 * Tests for lib/coach/session-notes.ts — encryption + coach_id scoping.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/encryption", () => ({
  encryptSessionNote: jest.fn((s: string) => `enc:v1:${s}`),
  decryptSessionNote: jest.fn((s: string) => (s.startsWith("enc:v1:") ? s.slice(7) : s)),
}));

type Call = { sql: string; bindings: unknown[] };
let calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls = [];
  const stmt = env.DB_SESSIONS._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_SESSIONS.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.first.mockResolvedValue(null);
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

import {
  createSessionNote,
  listSessionNotes,
  updateSessionNote,
  deleteSessionNote,
  countSessionNotes,
} from "@/lib/coach/session-notes";

describe("createSessionNote", () => {
  it("encrypts the note body before insert", async () => {
    const result = await createSessionNote({
      coachId:     "c1",
      clientId:    "cli1",
      note:        "Discussed emergency fund plan",
      sessionDate: "2026-05-01",
    });
    expect(result.ok).toBe(true);
    const insert = calls.find((c) => c.sql.includes("INSERT INTO session_notes"))!;
    expect(insert.bindings[1]).toBe("c1");
    expect(insert.bindings[2]).toBe("cli1");
    expect(insert.bindings[3]).toBe("enc:v1:Discussed emergency fund plan");
  });

  it("rejects an empty note", async () => {
    const result = await createSessionNote({ coachId: "c1", clientId: "cli1", note: "   ", sessionDate: "2026-05-01" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/empty/i);
  });

  it("rejects notes over 20,000 chars", async () => {
    const result = await createSessionNote({ coachId: "c1", clientId: "cli1", note: "x".repeat(20_001), sessionDate: "2026-05-01" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/20,?000/);
  });
});

describe("updateSessionNote", () => {
  it("encrypts on update when note changes and scopes by coach_id + id", async () => {
    const result = await updateSessionNote("c1", "n1", { note: "Revised plan" });
    expect(result.ok).toBe(true);
    const upd = calls.find((c) => c.sql.startsWith("UPDATE session_notes"))!;
    expect(upd.sql).toMatch(/WHERE coach_id = \? AND id = \?/);
    expect(upd.bindings[0]).toBe("enc:v1:Revised plan");
    expect(upd.bindings[upd.bindings.length - 2]).toBe("c1");
    expect(upd.bindings[upd.bindings.length - 1]).toBe("n1");
  });

  it("is a no-op when nothing changes", async () => {
    const result = await updateSessionNote("c1", "n1", {});
    expect(result.ok).toBe(true);
    expect(calls.find((c) => c.sql.startsWith("UPDATE session_notes"))).toBeUndefined();
  });

  it("rejects whitespace-only note edits", async () => {
    const result = await updateSessionNote("c1", "n1", { note: "  " });
    expect(result.ok).toBe(false);
  });
});

describe("deleteSessionNote", () => {
  it("scopes DELETE by coach_id AND id", async () => {
    const result = await deleteSessionNote("c1", "n1");
    expect(result.ok).toBe(true);
    const del = calls.find((c) => c.sql.startsWith("DELETE FROM session_notes"))!;
    expect(del.sql).toMatch(/WHERE coach_id = \? AND id = \?/);
    expect(del.bindings).toEqual(["c1", "n1"]);
  });
});

describe("listSessionNotes", () => {
  it("returns decrypted notes", async () => {
    env.DB_SESSIONS._stmt.all.mockResolvedValueOnce({
      results: [{ id: "n1", coach_id: "c1", client_id: "cli1", note: "enc:v1:abcd", session_date: "2026-05-01", created_at: "x", updated_at: "x" }],
      meta: {},
      success: true,
    });
    const rows = await listSessionNotes("c1", "cli1");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.note).toBe("abcd");
  });
});

describe("countSessionNotes", () => {
  it("filters by coach_id AND client_id", async () => {
    env.DB_SESSIONS._stmt.first.mockResolvedValueOnce({ n: 3 });
    const n = await countSessionNotes("c1", "cli1");
    expect(n).toBe(3);
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/WHERE coach_id = \? AND client_id = \?/);
    expect(call.bindings).toEqual(["c1", "cli1"]);
  });
});

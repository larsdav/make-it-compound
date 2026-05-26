/**
 * Tests for lib/coach/action-items.ts.
 *
 * Validation + double-scoping behaviours that don't need the full
 * server-action stack.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  create,
  updateByCoach,
  setStatusByClient,
  setStatusByCoach,
  ACTION_ITEM_MAX_TITLE,
  ACTION_ITEM_MAX_DETAIL,
} from "@/lib/coach/action-items";

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_SESSIONS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("create — validation", () => {
  it("rejects an empty title", async () => {
    const res = await create({ coachId: "c", clientId: "u", title: "   " });
    expect(res).toEqual({ ok: false, error: "Title is required" });
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects a title over the max", async () => {
    const res = await create({ coachId: "c", clientId: "u", title: "x".repeat(ACTION_ITEM_MAX_TITLE + 1) });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Title exceeds/);
  });

  it("rejects a detail over the max", async () => {
    const res = await create({
      coachId: "c", clientId: "u",
      title:   "Cancel Hulu",
      detail:  "x".repeat(ACTION_ITEM_MAX_DETAIL + 1),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Detail exceeds/);
  });

  it("rejects malformed due_date", async () => {
    const res = await create({ coachId: "c", clientId: "u", title: "Cancel Hulu", dueDate: "06/15/2026" });
    expect(res).toEqual({ ok: false, error: "Due date must be YYYY-MM-DD" });
  });

  it("happy path inserts on DB_SESSIONS with all fields", async () => {
    const res = await create({
      coachId:  "c1", clientId: "u1",
      title:    "  Cancel Hulu  ",
      detail:   "  Save $14/mo  ",
      dueDate:  "2026-06-15",
    });
    expect(res.ok).toBe(true);
    expect(env.DB_SESSIONS.prepare).toHaveBeenCalled();
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith(
      expect.any(String),       // generated id
      "c1", "u1",
      "Cancel Hulu",            // trimmed
      "Save $14/mo",            // trimmed
      "2026-06-15",
    );
  });
});

describe("updateByCoach — validation", () => {
  it("no-op (returns ok) when no fields are provided", async () => {
    const res = await updateByCoach({ coachId: "c", itemId: "i" });
    expect(res).toEqual({ ok: true });
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects bad due_date", async () => {
    const res = await updateByCoach({ coachId: "c", itemId: "i", dueDate: "tomorrow" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/YYYY-MM-DD/);
  });

  it("scopes update by coach_id", async () => {
    await updateByCoach({ coachId: "c-1", itemId: "item-1", title: "New title" });
    const sql = (env.DB_SESSIONS.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(sql).toMatch(/WHERE coach_id = \? AND id = \?/);
  });
});

describe("setStatusByClient — scoping", () => {
  it("scopes by client_id, not coach_id, so a malicious itemId is a no-op against someone else's row", async () => {
    await setStatusByClient("u-1", "item-1", "done");
    const sql = (env.DB_SESSIONS.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(sql).toMatch(/WHERE client_id = \? AND id = \?/);
    expect(sql).toMatch(/status != 'dismissed'/);
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith(
      "done", expect.any(String), "u-1", "item-1",
    );
  });
});

describe("setStatusByCoach — completed_at stamping", () => {
  it("stamps completed_at when transitioning to done", async () => {
    await setStatusByCoach("c-1", "item-1", "done");
    const args = (env.DB_SESSIONS._stmt.bind as jest.Mock).mock.calls.at(-1) as unknown[];
    expect(args[0]).toBe("done");
    expect(typeof args[1]).toBe("string");          // ISO completed_at
    expect(args[1]).not.toBeNull();
  });

  it("nulls completed_at when reopening", async () => {
    await setStatusByCoach("c-1", "item-1", "open");
    const args = (env.DB_SESSIONS._stmt.bind as jest.Mock).mock.calls.at(-1) as unknown[];
    expect(args[0]).toBe("open");
    expect(args[1]).toBeNull();
  });
});

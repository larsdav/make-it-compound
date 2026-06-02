/**
 * Tests for lib/coach/messages.ts.
 *
 * The security boundary lives in the two write paths (`sendByCoach` vs
 * `sendByClient`). These tests confirm:
 *   - Each path passes its sender role through to the INSERT verbatim.
 *   - Validation (empty / overlong) rejects without touching the DB.
 *   - markThreadRead flips only the OTHER side.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  sendByCoach,
  sendByClient,
  markThreadRead,
  MESSAGE_MAX_LENGTH,
} from "@/lib/coach/messages";

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_SESSIONS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("send validation", () => {
  it("rejects empty body", async () => {
    const res = await sendByCoach({ coachId: "c", clientId: "u", body: "   " });
    expect(res.ok).toBe(false);
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects body over MESSAGE_MAX_LENGTH", async () => {
    const res = await sendByClient({ coachId: "c", clientId: "u", body: "x".repeat(MESSAGE_MAX_LENGTH + 1) });
    expect(res.ok).toBe(false);
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });
});

describe("sender role boundary", () => {
  it("sendByCoach inserts with sender_role='coach'", async () => {
    const res = await sendByCoach({ coachId: "c1", clientId: "u1", body: "hi" });
    expect(res.ok).toBe(true);
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith(
      expect.any(String), "c1", "u1", "coach", "hi",
    );
  });

  it("sendByClient inserts with sender_role='client'", async () => {
    const res = await sendByClient({ coachId: "c1", clientId: "u1", body: "yo" });
    expect(res.ok).toBe(true);
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith(
      expect.any(String), "c1", "u1", "client", "yo",
    );
  });
});

describe("markThreadRead", () => {
  it("from the coach side flips messages where sender_role = 'client'", async () => {
    await markThreadRead("c1", "u1", "coach");
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith("c1", "u1", "client");
  });

  it("from the client side flips messages where sender_role = 'coach'", async () => {
    await markThreadRead("c1", "u1", "client");
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith("c1", "u1", "coach");
  });
});

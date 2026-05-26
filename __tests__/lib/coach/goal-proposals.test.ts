/**
 * Tests for lib/coach/goal-proposals.ts.
 *
 * Focus: the status-transition writes now must report ok=false when the
 * underlying UPDATE didn't change a row (race with another caller / wrong
 * scope). The audit log in the action layer relies on this to avoid
 * writing entries for proposals that didn't actually move state.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  create,
  withdrawByCoach,
  markAcceptedByClient,
  declineByClient,
  PROPOSAL_MAX_TITLE,
} from "@/lib/coach/goal-proposals";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("create — validation", () => {
  it("rejects empty title", async () => {
    const res = await create({ coachId: "c", clientId: "u", title: "  ", targetCents: 100 });
    expect(res.ok).toBe(false);
  });
  it("rejects title over max", async () => {
    const res = await create({ coachId: "c", clientId: "u", title: "x".repeat(PROPOSAL_MAX_TITLE + 1), targetCents: 100 });
    expect(res.ok).toBe(false);
  });
  it("rejects non-positive targetCents", async () => {
    expect((await create({ coachId: "c", clientId: "u", title: "t", targetCents: 0 })).ok).toBe(false);
    expect((await create({ coachId: "c", clientId: "u", title: "t", targetCents: -1 })).ok).toBe(false);
  });
  it("rejects malformed target date", async () => {
    const res = await create({ coachId: "c", clientId: "u", title: "t", targetCents: 100, targetDate: "06/15/2026" });
    expect(res.ok).toBe(false);
  });
  it("happy path inserts", async () => {
    env.DB_SESSIONS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 1 } });
    const res = await create({ coachId: "c", clientId: "u", title: "Vacation", targetCents: 250_000 });
    expect(res.ok).toBe(true);
  });
});

describe("status transitions report ok=false on no-op", () => {
  it("withdrawByCoach returns ok=false when no row changed", async () => {
    env.DB_SESSIONS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    const res = await withdrawByCoach("c", "missing-id");
    expect(res.ok).toBe(false);
  });
  it("withdrawByCoach returns ok=true when one row changed", async () => {
    env.DB_SESSIONS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 1 } });
    const res = await withdrawByCoach("c", "real-id");
    expect(res.ok).toBe(true);
  });
  it("markAcceptedByClient returns ok=false on race (changes=0)", async () => {
    env.DB_SESSIONS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    const res = await markAcceptedByClient("u", "p", "g");
    expect(res.ok).toBe(false);
  });
  it("declineByClient returns ok=false when proposal already decided", async () => {
    env.DB_SESSIONS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    const res = await declineByClient("u", "p");
    expect(res.ok).toBe(false);
  });
});

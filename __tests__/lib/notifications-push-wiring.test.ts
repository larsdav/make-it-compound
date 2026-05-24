/**
 * The one-line wiring in lib/notifications.ts → dispatchPushIfTokens.
 *
 *   1. Default (mobile_push_enabled flag off): push helper is NEVER called.
 *   2. Flag on: push helper is called once per new notification with the
 *      correct payload shape (title, body, url, collapseKey=type).
 *   3. Flag on + helper throws: notify() still returns the inserted id;
 *      the surrounding fire-and-forget catch absorbs it.
 *   4. Flag on + duplicate unread row: helper is NOT called (notify
 *      short-circuits before the insert path).
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const featureMock = jest.fn();
jest.mock("@/lib/features", () => ({
  isFeatureEnabled: (...args: unknown[]) => featureMock(...args),
}));

const dispatchMock = jest.fn();
jest.mock("@/lib/notifications/push", () => ({
  dispatchPushIfTokens: (...args: unknown[]) => dispatchMock(...args),
}));

import { notify } from "@/lib/notifications";
import type { NotificationType } from "@/lib/types/db";

/** Wait for fire-and-forget microtasks queued during notify(). */
async function flush() {
  // Two macrotask + microtask flushes — covers the void async IIFE plus
  // the inner awaits inside dispatchPushIfTokens.
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);                // no existing unread
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  featureMock.mockResolvedValue(false);
  dispatchMock.mockResolvedValue({ sent: 0, pruned: 0 });
});

describe("notify() → dispatchPushIfTokens wiring", () => {
  it("does NOT call the push helper when mobile_push_enabled is off (default)", async () => {
    // `bill_due` / `weekly_summary` are post-launch additions to NotificationType
    // referenced by the wiring test ahead of the type-union update. The cast keeps
    // the wiring assertion expressive without coupling these tests to the union order.
    await notify({ userId: "u1", type: "bill_due" as NotificationType, title: "T", body: "B" });
    await flush();
    expect(featureMock).toHaveBeenCalledWith("mobile_push_enabled");
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("calls the push helper exactly once with the expected payload shape when flag is on", async () => {
    featureMock.mockResolvedValue(true);
    const id = await notify({
      userId:    "u1",
      type:      "bill_due" as NotificationType,
      title:     "Netflix bill due",
      body:      "Charges tomorrow",
      actionUrl: "compound://bills",
    });
    expect(id).not.toBeNull();
    await flush();

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const [userId, payload, passedEnv] = dispatchMock.mock.calls[0];
    expect(userId).toBe("u1");
    expect(payload).toEqual({
      title:       "Netflix bill due",
      body:        "Charges tomorrow",
      url:         "compound://bills",
      collapseKey: "bill_due",
    });
    expect(passedEnv).toBe(env);
  });

  it("collapses on `type` so a backlog of the same notification only buzzes once on-device", async () => {
    featureMock.mockResolvedValue(true);
    await notify({ userId: "u1", type: "weekly_summary" as NotificationType, title: "Weekly summary" });
    await flush();
    expect(dispatchMock.mock.calls[0][1].collapseKey).toBe("weekly_summary");
  });

  it("notify() still returns the id when the push helper throws (fire-and-forget)", async () => {
    featureMock.mockResolvedValue(true);
    dispatchMock.mockRejectedValue(new Error("FCM exploded"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const id = await notify({ userId: "u1", type: "system", title: "T" });
    expect(id).not.toBeNull();
    await flush();
    spy.mockRestore();
  });

  it("does NOT call the push helper when notify() short-circuits on an unread duplicate", async () => {
    featureMock.mockResolvedValue(true);
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ id: "existing" });
    const id = await notify({ userId: "u1", type: "system", title: "T" });
    expect(id).toBe("existing");
    await flush();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("falls back to empty body when input.body is undefined", async () => {
    featureMock.mockResolvedValue(true);
    await notify({ userId: "u1", type: "system", title: "T" });
    await flush();
    expect(dispatchMock.mock.calls[0][1].body).toBe("");
  });
});

/**
 * The one-line wiring in lib/notifications.ts → dispatchPushIfTokens.
 *
 *   1. Push helper is called once per new notification with the correct
 *      payload shape (title, body, url, collapseKey=type).
 *   2. Helper throws: notify() still returns the inserted id; the
 *      surrounding fire-and-forget catch absorbs it.
 *   3. Duplicate unread row: helper is NOT called (notify short-circuits
 *      before the insert path).
 *
 * Push is unconditional now — there is no feature flag. It no-ops on the
 * server when the user has no registered device tokens, so calling it for
 * every notification is safe.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
  waitUntil:   (p: Promise<unknown>) => { void p; },
}));

// Notification prefs gate: default all-enabled so notify() never drops.
jest.mock("@/lib/notification-prefs", () => ({
  getNotificationPrefs: () => Promise.resolve({}),
  gateForNotificationType: () => null,
}));

const dispatchMock = jest.fn();
jest.mock("@/lib/notifications/push", () => ({
  // The channel map is pure — keep the real one so the payload assertions
  // below cover the type → Android channel routing too.
  androidChannelForType:
    jest.requireActual("@/lib/notifications/push").androidChannelForType,
  dispatchPushIfTokens: (...args: unknown[]) => dispatchMock(...args),
}));

import { notify } from "@/lib/notifications";
import type { NotificationType } from "@/lib/types/db";

/** Wait for fire-and-forget microtasks queued during notify(). */
async function flush() {
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_NOTIFS._stmt;
  env.DB_NOTIFS.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);                // no existing unread
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  dispatchMock.mockResolvedValue({ sent: 0, pruned: 0 });
});

describe("notify() → dispatchPushIfTokens wiring", () => {
  it("calls the push helper exactly once with the expected payload shape", async () => {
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
      // The mobile client routes taps + labels push analytics by data.type.
      data:        { type: "bill_due" },
      collapseKey: "bill_due",
      // Unmapped types land on the catch-all "account" channel.
      channelId:   "account",
    });
    expect(passedEnv).toBe(env);
  });

  it("collapses on `type` so a backlog of the same notification only buzzes once on-device", async () => {
    await notify({ userId: "u1", type: "weekly_summary" as NotificationType, title: "Weekly summary" });
    await flush();
    expect(dispatchMock.mock.calls[0][1].collapseKey).toBe("weekly_summary");
  });

  it("notify() still returns the id when the push helper throws (fire-and-forget)", async () => {
    dispatchMock.mockRejectedValue(new Error("FCM exploded"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const id = await notify({ userId: "u1", type: "system", title: "T" });
    expect(id).not.toBeNull();
    await flush();
    spy.mockRestore();
  });

  it("does NOT call the push helper when notify() short-circuits on an unread duplicate", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce({ id: "existing" });
    const id = await notify({ userId: "u1", type: "system", title: "T" });
    expect(id).toBe("existing");
    await flush();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("falls back to empty body when input.body is undefined", async () => {
    await notify({ userId: "u1", type: "system", title: "T" });
    await flush();
    expect(dispatchMock.mock.calls[0][1].body).toBe("");
  });
});

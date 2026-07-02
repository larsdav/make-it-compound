/**
 * Foreground re-presentation on Android. The server sends an FCM `notification`
 * block, which Android silently drops while the app is foregrounded
 * (expo/expo#11068) — presentForegroundPush rebuilds it as an immediate local
 * notification on the per-type channel. iOS and local notifications are no-ops,
 * and our own re-presented copy must not loop.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { scheduleNotificationAsync } = vi.hoisted(() => ({ scheduleNotificationAsync: vi.fn() }));

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  AndroidNotificationPriority: { HIGH: "high" },
  scheduleNotificationAsync,
}));
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }));
vi.mock("../../lib/api", () => ({ api: { devices: { register: vi.fn() } } }));

import { androidChannelForType, presentForegroundPush } from "../../lib/push";

// Minimal stand-in for an expo Notification with a remote-push trigger.
function pushNotification(
  content: { title?: string | null; body?: string | null; data?: Record<string, unknown> },
  trigger: unknown = { type: "push" },
) {
  return {
    request: { identifier: "x", content, trigger },
  } as unknown as Parameters<typeof presentForegroundPush>[0];
}

describe("androidChannelForType", () => {
  it("maps types to the channels the client creates", () => {
    expect(androidChannelForType("budget_threshold_over")).toBe("budget-alerts");
    expect(androidChannelForType("spending_anomaly")).toBe("budget-alerts");
    expect(androidChannelForType("coach_message")).toBe("coach-activity");
    expect(androidChannelForType("coach_invoice")).toBe("coach-activity");
    expect(androidChannelForType("plaid_reauth_required")).toBe("account");
    expect(androidChannelForType(undefined)).toBe("account");
  });
});

describe("presentForegroundPush", () => {
  beforeEach(() => scheduleNotificationAsync.mockClear());
  afterEach(() => vi.restoreAllMocks());

  it("re-presents a remote push on its per-type channel", async () => {
    await presentForegroundPush(
      pushNotification({ title: "Over budget", body: "Dining is at 90%", data: { type: "budget_threshold_over" } }),
    );
    expect(scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    const arg = scheduleNotificationAsync.mock.calls[0]![0];
    expect(arg.trigger).toEqual({ channelId: "budget-alerts" });
    expect(arg.content.title).toBe("Over budget");
    expect(arg.content.data.__micForegroundPresented).toBe("1");
  });

  it("does not loop on our own re-presented copy", async () => {
    await presentForegroundPush(
      pushNotification({ title: "x", body: "y", data: { type: "coach_message", __micForegroundPresented: "1" } }),
    );
    expect(scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it("ignores local (non-remote) notifications", async () => {
    await presentForegroundPush(pushNotification({ title: "x", body: "y" }, null));
    expect(scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it("skips a payload with no title and no body", async () => {
    await presentForegroundPush(pushNotification({ data: { type: "coach_message" } }));
    expect(scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});

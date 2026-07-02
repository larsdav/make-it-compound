/**
 * Push deep-link routing — server notifications carry the WEB actionUrl in
 * data.url; routeForPushData maps web paths (and notification types) onto
 * mobile routes. Quiet hours are enforced SERVER-side (lib/notifications/
 * push.ts in the web repo), so there is no client isQuietHours to test —
 * this file covers the routing table instead.
 */

import { describe, expect, it, vi } from "vitest";

import { performPushTap, pushNotificationType, routeForPushData } from "../../lib/push";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
// setNotificationHandler runs at module load (foreground presentation);
// AndroidNotificationPriority is read in its config. Both must exist on the mock.
vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  AndroidNotificationPriority: { HIGH: "high" },
}));
// expo-constants pulls expo-modules-core, whose browser shim reads the
// native-injected __DEV__ global — undefined under vitest. Mock it out.
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }));
vi.mock("../../lib/api", () => ({ api: { devices: { register: vi.fn() } } }));

describe("routeForPushData", () => {
  it("maps web action URLs onto mobile routes", () => {
    expect(routeForPushData({ url: "/app/budget?cover=abc" })).toBe("/(app)/budget");
    expect(routeForPushData({ url: "/app/transactions" })).toBe("/(app)/transactions");
    expect(routeForPushData({ url: "/app/accounts" })).toBe("/(app)/accounts");
    expect(routeForPushData({ url: "/app/settings/billing" })).toBe("/(app)/settings/subscription");
    expect(routeForPushData({ url: "/app/coach" })).toBe("/(app)/coach");
    expect(routeForPushData({ url: "/app/bills" })).toBe("/(app)/bills");
    expect(routeForPushData({ url: "/app/subscriptions" })).toBe("/(app)/subscriptions");
    expect(routeForPushData({ url: "/app/reports" })).toBe("/(app)/reports");
    expect(routeForPushData({ url: "/app/goals" })).toBe("/(app)/goals");
    expect(routeForPushData({ url: "/app/debts" })).toBe("/(app)/debts");
    expect(routeForPushData({ url: "/app/notifications" })).toBe("/(app)/notifications");
  });

  it("falls back to the app home for unknown /app paths", () => {
    expect(routeForPushData({ url: "/app/something-new" })).toBe("/(app)");
  });

  it("routes by notification type when no url is present", () => {
    expect(routeForPushData({ type: "budget_threshold_warning" })).toBe("/(app)/budget");
    expect(routeForPushData({ type: "plaid_reauth_required" })).toBe("/(app)/accounts");
    expect(routeForPushData({ type: "subscription_payment_failed" })).toBe(
      "/(app)/settings/subscription",
    );
    expect(routeForPushData({ type: "coach_message" })).toBe("/(app)/coach");
    expect(routeForPushData({ type: "spending_anomaly" })).toBe("/(app)/transactions");
    expect(routeForPushData({ type: "recurring_detected" })).toBe("/(app)/subscriptions");
    expect(routeForPushData({ type: "monthly_report" })).toBe("/(app)/reports");
    expect(routeForPushData({ type: "subscription_trial_ending" })).toBe(
      "/(app)/settings/subscription",
    );
    expect(routeForPushData({ type: "plaid_connected" })).toBe("/(app)/accounts");
    // Coach-issued bill → the subscription screen hosting ClientInvoicesCard
    // (same target its /app/settings/billing actionUrl resolves to).
    expect(routeForPushData({ type: "coach_invoice" })).toBe("/(app)/settings/subscription");
  });

  it("extracts the server-stamped notification type for analytics", () => {
    expect(pushNotificationType({ type: "coach_message" })).toBe("coach_message");
    expect(pushNotificationType({ url: "/app/budget" })).toBe("unknown");
    expect(pushNotificationType(null)).toBe("unknown");
    expect(pushNotificationType(undefined)).toBe("unknown");
  });

  it("returns null for unrecognized payloads (stay put)", () => {
    expect(routeForPushData({ type: "totally_unknown" })).toBeNull();
    expect(routeForPushData({})).toBeNull();
    expect(routeForPushData(null)).toBeNull();
    expect(routeForPushData(undefined)).toBeNull();
  });
});

describe("performPushTap", () => {
  // Regression: the daily safe-to-spend notification (actionUrl "/app", type
  // "system") landed on a BLANK screen because the tap handler used
  // router.push("/(app)") — pushing the bare (app) group layout mounts a
  // second Tabs navigator with no child screen selected. It must navigate to
  // the dashboard root instead.
  it("navigates to the dashboard for the daily safe-to-spend notification", () => {
    const navigate = vi.fn();
    const target = performPushTap({ url: "/app", type: "system" }, navigate);
    expect(target).toBe("/(app)");
    expect(navigate).toHaveBeenCalledWith("/(app)");
  });

  it("navigates to the resolved leaf route for a deep-linked notification", () => {
    const navigate = vi.fn();
    expect(performPushTap({ url: "/app/budget" }, navigate)).toBe("/(app)/budget");
    expect(navigate).toHaveBeenCalledWith("/(app)/budget");
  });

  it("stays put (no navigation) for an unrecognized payload", () => {
    const navigate = vi.fn();
    expect(performPushTap({}, navigate)).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });
});

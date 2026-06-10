/**
 * Push deep-link routing — server notifications carry the WEB actionUrl in
 * data.url; routeForPushData maps web paths (and notification types) onto
 * mobile routes. Quiet hours are enforced SERVER-side (lib/notifications/
 * push.ts in the web repo), so there is no client isQuietHours to test —
 * this file covers the routing table instead.
 */

import { describe, expect, it, vi } from "vitest";

import { routeForPushData } from "../../lib/push";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-notifications", () => ({}));
vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }));
vi.mock("../../lib/api", () => ({ api: { devices: { register: vi.fn() } } }));

describe("routeForPushData", () => {
  it("maps web action URLs onto mobile routes", () => {
    expect(routeForPushData({ url: "/app/budget?cover=abc" })).toBe("/(app)/budget");
    expect(routeForPushData({ url: "/app/transactions" })).toBe("/(app)/transactions");
    expect(routeForPushData({ url: "/app/accounts" })).toBe("/(app)/accounts");
    expect(routeForPushData({ url: "/app/settings/billing" })).toBe("/(app)/settings/subscription");
    expect(routeForPushData({ url: "/app/coach" })).toBe("/(app)/coach");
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
  });

  it("returns null for unrecognized payloads (stay put)", () => {
    expect(routeForPushData({ type: "totally_unknown" })).toBeNull();
    expect(routeForPushData({})).toBeNull();
    expect(routeForPushData(null)).toBeNull();
    expect(routeForPushData(undefined)).toBeNull();
  });
});

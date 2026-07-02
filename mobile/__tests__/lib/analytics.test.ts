/**
 * lib/analytics — trackEvent's fire-and-forget contract: the call is
 * synchronous, forwards to POST /api/analytics/event, and a failed write is
 * swallowed entirely (an unhandled rejection would surface as a crash/red
 * box in RN — vitest fails the test file if one leaks).
 */

import { describe, expect, it, vi } from "vitest";

const { event } = vi.hoisted(() => ({ event: vi.fn() }));
vi.mock("../../lib/api", () => ({ api: { analytics: { event } } }));

import { trackEvent } from "../../lib/analytics";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("trackEvent", () => {
  it("forwards event, metadata, and value to the API client", async () => {
    event.mockResolvedValueOnce(undefined);
    trackEvent("push_notification_tapped", { notification_type: "coach_invoice" }, 1);
    await flush();
    expect(event).toHaveBeenCalledWith(
      "push_notification_tapped",
      { notification_type: "coach_invoice" },
      1,
    );
  });

  it("swallows a rejected analytics write — never throws, no unhandled rejection", async () => {
    event.mockRejectedValueOnce(new Error("analytics endpoint down"));
    expect(() => trackEvent("app_opened")).not.toThrow();
    await flush(); // an unhandled rejection here would fail the test file
  });
});

/**
 * trackEvent (lib/analytics/events.ts) — Zod validation, datapoint mapping,
 * and the no-PII allowlist helpers in lib/budget-methods/defaults.ts.
 */

import { trackEvent } from "@/lib/analytics/events";
import {
  analyticsSinkingFundName,
  analyticsZeroBasedGroup,
  isCustomZeroBasedCategory,
} from "@/lib/budget-methods/defaults";

jest.mock("@/lib/log", () => ({
  logger: { child: () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() }) },
}));

const USER = "11111111-1111-4111-8111-111111111111";
const COACH = "22222222-2222-4222-8222-222222222222";

function makeEnv() {
  const writeDataPoint = jest.fn();
  return { env: { ANALYTICS: { writeDataPoint } } as never, writeDataPoint };
}

describe("trackEvent", () => {
  it("writes a validated event with the actor in blob2/index1 and metadata in blob4", () => {
    const { env, writeDataPoint } = makeEnv();
    trackEvent(env, "onboarding.method_selected", {
      user_id: USER,
      method:  "plan_ahead",
      source:  "new_signup",
    });

    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const point = writeDataPoint.mock.calls[0]![0] as {
      blobs: string[]; doubles: number[]; indexes: string[];
    };
    expect(point.blobs[0]).toBe("onboarding.method_selected");
    expect(point.blobs[1]).toBe(USER);
    expect(point.indexes[0]).toBe(USER);
    const metadata = JSON.parse(point.blobs[3]!) as Record<string, string>;
    expect(metadata.method).toBe("plan_ahead");
    expect(metadata.source).toBe("new_signup");
    expect(metadata.user_id).toBeUndefined(); // ids never duplicated into metadata
  });

  it("maps the designated numeric field into double1", () => {
    const { env, writeDataPoint } = makeEnv();
    trackEvent(env, "onboarding.completed", {
      user_id:             USER,
      method:              "zero_based",
      source:              "migration",
      steps_completed:     2,
      minutes_to_complete: 17,
    });
    const point = writeDataPoint.mock.calls[0]![0] as { doubles: number[] };
    expect(point.doubles[0]).toBe(17);
  });

  it("routes coach_id to blob3 and uses client_id as the index actor", () => {
    const { env, writeDataPoint } = makeEnv();
    trackEvent(env, "coach.session_prep_generated", {
      coach_id:   COACH,
      client_id:  USER,
      method:     null,
      success:    true,
      was_cached: false,
    });
    const point = writeDataPoint.mock.calls[0]![0] as { blobs: string[]; indexes: string[] };
    expect(point.blobs[1]).toBe(USER);
    expect(point.blobs[2]).toBe(COACH);
    // nulls are omitted from metadata; booleans are stringified
    const metadata = JSON.parse(point.blobs[3]!) as Record<string, string>;
    expect(metadata.method).toBeUndefined();
    expect(metadata.success).toBe("true");
  });

  it("drops an invalid payload instead of writing or throwing", () => {
    const { env, writeDataPoint } = makeEnv();
    trackEvent(env, "onboarding.method_selected", {
      user_id: "not-a-uuid",
      method:  "plan_ahead",
      source:  "new_signup",
    });
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("no-ops without the ANALYTICS binding", () => {
    expect(() =>
      trackEvent({} as never, "migration.interstitial_shown", { user_id: USER }),
    ).not.toThrow();
  });
});

describe("analytics allowlist helpers (no free-text user content)", () => {
  it("passes preset sinking-fund names through and masks custom ones", () => {
    expect(analyticsSinkingFundName("Car repair")).toBe("Car repair");
    expect(analyticsSinkingFundName("Trip to see grandma")).toBe("custom");
  });

  it("passes preset zero-based groups through and masks custom ones", () => {
    expect(analyticsZeroBasedGroup("Housing")).toBe("Housing");
    expect(analyticsZeroBasedGroup("My secret stuff")).toBe("custom");
  });

  it("flags categories outside the suggested defaults as custom", () => {
    expect(isCustomZeroBasedCategory("Food", "Groceries")).toBe(false);
    expect(isCustomZeroBasedCategory("Food", "Sushi nights")).toBe(true);
    expect(isCustomZeroBasedCategory("Made-up group", "Groceries")).toBe(true);
  });
});

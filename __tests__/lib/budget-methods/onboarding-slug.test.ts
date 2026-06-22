/**
 * Guard test for the /app/onboarding/[method]/restore-offer interstitial.
 *
 * Regression: the page resolved the `[method]` URL slug → budget method via a
 * hand-maintained map that drifted from METHOD_ONBOARDING_PATH, shipping two
 * 404s — envelope was missing entirely (the reported bug) and plan_ahead was
 * keyed "plan-ahead" while its onboarding path slug is "three-buckets". The map
 * is now DERIVED from METHOD_ONBOARDING_PATH; this test pins the contract so a
 * future hand-edit can't silently 404 a method again.
 *
 * Contract: the change route builds the restore-offer URL as
 * `${METHOD_ONBOARDING_PATH[method]}/restore-offer`, so the slug the page
 * receives is the LAST segment of the onboarding path. Every implemented method
 * must round-trip: path slug → ONBOARDING_SLUG_TO_METHOD → same method.
 */

import {
  IMPLEMENTED_METHODS,
  METHOD_ONBOARDING_PATH,
  ONBOARDING_SLUG_TO_METHOD,
} from "@/lib/budget-methods/types";

describe("restore-offer onboarding slug → method", () => {
  it.each(IMPLEMENTED_METHODS)(
    "round-trips %s through its onboarding-path slug",
    (method) => {
      const slug = METHOD_ONBOARDING_PATH[method].split("/").pop()!;
      expect(ONBOARDING_SLUG_TO_METHOD[slug]).toBe(method);
    },
  );

  it("resolves the envelope slug (the 2026-06-22 404 regression)", () => {
    expect(ONBOARDING_SLUG_TO_METHOD["envelope"]).toBe("envelope");
  });

  it("covers every implemented method (no missing slug)", () => {
    expect(Object.values(ONBOARDING_SLUG_TO_METHOD).sort()).toEqual(
      [...IMPLEMENTED_METHODS].sort(),
    );
  });
});

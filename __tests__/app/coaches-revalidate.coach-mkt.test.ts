/**
 * Regression (coach-mkt #3): the public coach directory must NOT be a
 * build-frozen static page. It does a request-time D1 read (unavailable at
 * build), so without an ISR/dynamic directive it would prerender the empty
 * "directory is filling up" state permanently and paused coaches could never
 * drop off. `export const revalidate = 300` opts it into a 5-minute ISR window
 * (matches the marketingCache s-maxage=300 edge policy).
 */

jest.mock("@/components/layout/PageHero", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/seo/JsonLd", () => ({ __esModule: true, default: () => null }));
jest.mock("@/lib/cf-context", () => ({ getEnvAsync: jest.fn() }));
jest.mock("@/lib/r2-public-url", () => ({ r2Url: (k: string) => k }));

import * as CoachesPage from "@/app/(main)/coaches/page";

describe("public /coaches directory caching", () => {
  it("declares a 5-minute revalidate window (not build-frozen static)", () => {
    expect(CoachesPage.revalidate).toBe(300);
  });
});

/**
 * Regression: /c/[slug] (public coach landing page) must carry a 5-minute
 * ISR window, not stay implicitly fully-dynamic (uncached on every request,
 * the state it was in before this fix — no `revalidate` and no `dynamic`
 * export at all).
 *
 * Mirrors the sibling /coaches directory's `revalidate = 300`
 * (__tests__/app/coaches-revalidate.coach-mkt.test.ts) — same D1-at-request-
 * time data path (getPublicCoachBySlug → compound-core) and the same
 * marketingCache s-maxage=300 edge policy this route already carries in
 * next.config.ts.
 *
 * Deliberately NO generateStaticParams: coach slugs live in D1, which isn't
 * reachable at build time (unlike Sanity's HTTP API), so this dynamic
 * segment has no known params to prerender with — dynamicParams defaults to
 * true, so every slug renders on demand at first request (in the Worker,
 * where D1 works) and ISR caches that result for the window below.
 */

jest.mock("@/lib/coach/slug", () => ({ getPublicCoachBySlug: jest.fn() }));
jest.mock("@/lib/r2-public-url", () => ({ r2Url: (k: string) => k }));
jest.mock("@/components/seo/JsonLd", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/coach/SchedulerEmbed", () => ({ __esModule: true, default: () => null }));

import * as CoachLandingPage from "@/app/(main)/c/[slug]/page";

describe("public /c/[slug] coach landing page caching", () => {
  it("declares a 5-minute revalidate window (not build-frozen static, not uncached-forever dynamic)", () => {
    expect(CoachLandingPage.revalidate).toBe(300);
  });

  it("does not declare generateStaticParams — D1 coach slugs aren't known at build time", () => {
    expect((CoachLandingPage as { generateStaticParams?: unknown }).generateStaticParams).toBeUndefined();
  });
});

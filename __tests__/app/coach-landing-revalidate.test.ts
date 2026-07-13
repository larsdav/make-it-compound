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
 * generateStaticParams is declared but returns a CONSTANT [] — coach slugs
 * live in D1, which isn't reachable at build time (unlike Sanity's HTTP
 * API), so nothing is prerendered and the build never touches D1. The empty
 * export is load-bearing anyway: it's what opts a dynamic segment into
 * route-level ISR at all (without it the route stays fully dynamic and
 * `revalidate` never applies — verified in the build's route table:
 * ƒ without it, ● with it). dynamicParams defaults to true, so every slug
 * renders on demand at first request (in the Worker, where D1 works) and
 * ISR caches that result for the window below.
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

  it("declares generateStaticParams returning a constant [] — the ISR opt-in that never touches D1 at build", () => {
    const gsp = (CoachLandingPage as { generateStaticParams?: () => unknown }).generateStaticParams;
    expect(typeof gsp).toBe("function");
    // Constant empty list: nothing prerendered, no build-time D1 access.
    expect(gsp!()).toEqual([]);
  });
});

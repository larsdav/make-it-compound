/**
 * Regression: /blog/[slug] must be static + ISR (revalidate=3600), not
 * force-dynamic.
 *
 * It was force-dynamic from 2026-07-02 (incident: the root layout's
 * headers() call threw DynamicServerError under static generation) until
 * 2026-07-10. That headers() call was removed 2026-07-08 (the `dark` class
 * is now stamped pre-paint by PortalThemeScript, mounted only in the portal
 * layouts) and NEXT_PUBLIC_SANITY_PROJECT_ID is now guaranteed present at
 * build time (committed in .env.build.{prod,dev}, guarded by
 * __tests__/build-env.test.ts), so static generation is safe again.
 *
 * generateStaticParams must still tolerate a missing/placeholder Sanity
 * build env by returning [] — dynamicParams defaults to true, so an empty
 * list just means every slug renders on-demand at request time instead of
 * crashing the build (this exact guard is what protected the sibling
 * /blog index's getPosts() in the 2026-07-10 incident postmortem).
 */

const mockFetch = jest.fn();
jest.mock("@/lib/sanity", () => ({
  client: { fetch: (...args: unknown[]) => mockFetch(...args) },
  urlFor: () => ({
    width: () => ({ height: () => ({ auto: () => ({ quality: () => ({ url: () => "https://example.com/img.png" }) }) }) }),
  }),
}));
// @portabletext/react ships ESM-only and isn't transformed under jest's
// default (next/jest) config — stub it (and the page's other leaf UI
// imports, several of which transitively pull in more ESM-only packages,
// e.g. NewsletterSignup → @marsidev/react-turnstile) rather than touch
// jest.config.ts. This suite only exercises generateStaticParams/
// revalidate, never the rendered page body.
jest.mock("@portabletext/react", () => ({ PortableText: () => null }));
jest.mock("@/components/ui/Avatar", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/ui/Button", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/blog/ShareButtons", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/seo/JsonLd", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/blog/TableOfContents", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/marketing/NewsletterSignup", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/ui/TextLink", () => ({ __esModule: true, default: () => null }));

import * as BlogPostPage from "@/app/(main)/blog/[slug]/page";

describe("blog post page caching", () => {
  const ORIGINAL_PROJECT_ID = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;

  afterEach(() => {
    jest.clearAllMocks();
    if (ORIGINAL_PROJECT_ID === undefined) delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
    else process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = ORIGINAL_PROJECT_ID;
  });

  it("declares a 1-hour revalidate window", () => {
    expect(BlogPostPage.revalidate).toBe(3600);
  });

  it("does not force fully-dynamic rendering", () => {
    expect((BlogPostPage as { dynamic?: unknown }).dynamic).toBeUndefined();
  });

  it("generateStaticParams returns [] (never throws) when the Sanity build env is missing", async () => {
    delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
    await expect(BlogPostPage.generateStaticParams()).resolves.toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("generateStaticParams returns [] when the Sanity build env is the CI placeholder", async () => {
    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "placeholder";
    await expect(BlogPostPage.generateStaticParams()).resolves.toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("generateStaticParams maps Sanity post slugs to route params when the build env is set", async () => {
    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "gyw86hod";
    mockFetch.mockResolvedValueOnce([
      { slug: { current: "post-a" } },
      { slug: { current: "post-b" } },
    ]);
    await expect(BlogPostPage.generateStaticParams()).resolves.toEqual([
      { slug: "post-a" },
      { slug: "post-b" },
    ]);
  });
});

import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { PortableText, type PortableTextComponents } from "@portabletext/react";
import { client, urlFor } from "@/lib/sanity";
import Avatar from "@/components/ui/Avatar";
import Button from "@/components/ui/Button";
import ShareButtons from "@/components/blog/ShareButtons";
import JsonLd from "@/components/seo/JsonLd";
import TableOfContents, { type TocEntry } from "@/components/blog/TableOfContents";
import NewsletterSignup from "@/components/marketing/NewsletterSignup";
import TextLink from "@/components/ui/TextLink";
import { SITE_URL } from "@/lib/constants";
import { PUBLISHED_FILTER } from "@/lib/blog/posts";
import { PUBLISHER_JSONLD } from "@/lib/seo/organization";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

interface BodyBlock { _type: string; style?: string; children?: { text?: string }[] }
function extractToc(body: unknown[]): TocEntry[] {
  const seen = new Map<string, number>();
  return body.flatMap((block: unknown) => {
    const b = block as BodyBlock;
    if (b._type !== "block") return [];
    if (b.style !== "h2" && b.style !== "h3") return [];
    const text = (b.children ?? []).map((c) => c.text ?? "").join("");
    if (!text) return [];
    const base = slugify(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const id = count === 0 ? base : `${base}-${count}`;
    return [{ id, text, level: b.style === "h2" ? 2 : 3 }];
  });
}

function readingTime(body: unknown[]): string {
  const text = body
    .flatMap((block: unknown) => {
      const b = block as BodyBlock;
      return b._type === "block" ? (b.children ?? []).map((c) => c.text ?? "") : [];
    })
    .join(" ");
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.round(words / 200));
  return `${minutes} min read`;
}

interface Category {
  title: string;
}

interface Author {
  name: string;
  image: { asset: { _ref: string } } | null;
}

interface RelatedPost {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
}

interface Post {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  _createdAt: string;
  _updatedAt: string;
  mainImage: { asset: { _ref: string }; alt?: string } | null;
  excerpt: string | null;
  body: unknown[] | null;
  categories: Category[] | null;
  author: Author | null;
  showDisclaimer: boolean | null;
}

async function getPost(slug: string): Promise<Post | null> {
  return client.fetch(
    `*[_type == "post" && slug.current == $slug && ${PUBLISHED_FILTER}][0] {
      _id,
      _createdAt,
      _updatedAt,
      title,
      slug,
      publishedAt,
      mainImage,
      excerpt,
      body,
      showDisclaimer,
      "categories": categories[]->{ title },
      "author": author->{ name, image }
    }`,
    { slug },
    { next: { revalidate: 3600 } }
  );
}

/**
 * Slug-rename safety net: when no post matches the requested slug, look for a
 * post whose `slugHistory` (maintained by editors in Studio on rename — see
 * sanity/schemaTypes/postType.ts) contains it, and return the CURRENT slug so
 * the caller can 301 instead of 404ing a URL that may hold backlinks/rankings.
 */
async function getRedirectSlug(oldSlug: string): Promise<string | null> {
  const row: { slug: { current: string } } | null = await client.fetch(
    `*[_type == "post" && $oldSlug in slugHistory && ${PUBLISHED_FILTER}][0] { slug }`,
    { oldSlug },
    { next: { revalidate: 3600 } }
  );
  return row?.slug.current ?? null;
}

async function getRelatedPosts(currentId: string, categoryTitles: string[]): Promise<RelatedPost[]> {
  if (!categoryTitles.length) {
    return client.fetch(
      `*[_type == "post" && _id != $currentId && ${PUBLISHED_FILTER}] | order(publishedAt desc) [0..2] {
        _id, title, slug, publishedAt
      }`,
      { currentId },
      { next: { revalidate: 3600 } }
    );
  }
  return client.fetch(
    `*[_type == "post" && _id != $currentId && ${PUBLISHED_FILTER} && count((categories[]->title)[@ in $cats]) > 0] | order(publishedAt desc) [0..2] {
      _id, title, slug, publishedAt
    }`,
    { currentId, cats: categoryTitles },
    { next: { revalidate: 3600 } }
  );
}

// Static + ISR, revalidating every hour (matches the per-fetch
// `next: { revalidate: 3600 }` above and the sibling opengraph-image route).
// This was force-dynamic from 2026-07-02–2026-07-10 (see git history) because
// the ROOT layout's headers() call threw DynamicServerError under static
// generation; that headers() call was removed 2026-07-08 (the `dark` class is
// now stamped pre-paint by PortalThemeScript, mounted only in the portal
// layouts — verified: no headers()/cookies()/connection() call anywhere in
// app/layout.tsx, app/(main)/layout.tsx, or this page's own component tree).
// generateStaticParams tolerates a missing/placeholder Sanity build env by
// returning [] — dynamicParams defaults to true, so an empty list just means
// every slug renders on-demand at request time instead of at build time,
// never a build crash. NEXT_PUBLIC_SANITY_PROJECT_ID is now guaranteed
// present at build time (committed in .env.build.{prod,dev}, guarded by
// __tests__/build-env.test.ts) so that fallback path shouldn't trigger in a
// real build, but the guard stays as defense-in-depth.
export const revalidate = 3600;

export async function generateStaticParams() {
  if (!process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || process.env.NEXT_PUBLIC_SANITY_PROJECT_ID === "placeholder") {
    return [];
  }
  const slugs: { slug: { current: string } }[] = await client.fetch(
    `*[_type == "post" && ${PUBLISHED_FILTER}]{ slug }`
  );
  return slugs.map(({ slug }) => ({ slug: slug.current }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post: { title: string; excerpt: string | null; mainImage: { asset: { _ref: string } } | null } | null =
    await client.fetch(
      `*[_type == "post" && slug.current == $slug && ${PUBLISHED_FILTER}][0] { title, excerpt, mainImage }`,
      { slug },
      { next: { revalidate: 3600 } }
    );

  // Throw notFound() HERE, not just in the page body — metadata resolves
  // before streaming starts, so a fallback title here ships the whole
  // response as HTTP 200 (soft 404); throwing gets Google a real 404.
  // Renamed slugs 301 to the current URL first (also a throw, so it too
  // must happen at metadata time to carry the right status).
  if (!post) {
    const current = await getRedirectSlug(slug);
    if (current) permanentRedirect(`/blog/${current}`);
    notFound();
  }

  // OG image: when the author uploaded a Sanity mainImage, set it explicitly
  // here — a metadata image overrides the file-convention image, so the real
  // photo wins. When there's NO mainImage, we deliberately omit `images` and
  // let opengraph-image.tsx supply the dynamic branded card (with the post
  // title) via Next's file convention. This keeps exactly one og:image per
  // post without hardcoding the convention's hashed URL.
  return {
    title: post.title,
    description: post.excerpt ?? undefined,
    openGraph: {
      title: post.title,
      description: post.excerpt ?? undefined,
      type: "article",
      url: `${SITE_URL}/blog/${slug}`,
      ...(post.mainImage && {
        images: [
          {
            url: urlFor(post.mainImage).width(1200).height(630).auto("format").quality(85).url(),
            width: 1200,
            height: 630,
          },
        ],
      }),
    },
    twitter: { card: "summary_large_image" },
    alternates: {
      canonical: `/blog/${slug}`,
      // Repeated because page-level alternates replaces the root's (see /blog).
      types: { "application/rss+xml": [{ url: "/feed.xml", title: "Make It Compound Blog" }] },
    },
  };
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default async function BlogPost({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = await getPost(slug);

  if (!post) {
    const current = await getRedirectSlug(slug);
    if (current) permanentRedirect(`/blog/${current}`);
    notFound();
  }

  const categoryTitles = post.categories?.map((c) => c.title) ?? [];
  const related = await getRelatedPosts(post._id, categoryTitles);

  const bodyArr = (post.body ?? []) as Parameters<typeof PortableText>[0]["value"];
  const hasBody = Array.isArray(bodyArr) ? bodyArr.length > 0 : !!bodyArr;
  const toc = Array.isArray(post.body) ? extractToc(post.body) : [];

  // Build an ordered list of heading IDs matching the toc (same deduplication logic).
  // The renderer pops IDs in document order so each heading gets its unique anchor.
  const headingIds = toc.map((e) => e.id);
  let headingIdx = 0;
  function nextHeadingId(): string {
    return headingIds[headingIdx++] ?? "";
  }

  const portableTextComponents: PortableTextComponents = {
    block: {
      h2: ({ children }) => {
        return <h2 id={nextHeadingId()}>{children}</h2>;
      },
      h3: ({ children }) => {
        return <h3 id={nextHeadingId()}>{children}</h3>;
      },
    },
    marks: {
      // "Site page" annotation (sanity/schemaTypes/blockContentType.ts) —
      // client-side navigation + a guaranteed-relative href. Renders plain
      // children if the path is somehow missing/malformed rather than a
      // broken link.
      internalLink: ({ children, value }: { children: React.ReactNode; value?: { path?: string } }) =>
        value?.path?.startsWith("/") ? (
          <Link href={value.path}>{children}</Link>
        ) : (
          <>{children}</>
        ),
    },
    types: {
      table: ({ value }: { value: { rows?: { cells?: string[] }[] } }) => (
        <div className="overflow-x-auto my-8 rounded-xl border border-stone-200">
          <table className="min-w-full text-sm text-left">
            <tbody>
              {value.rows?.map((row, rowIndex) => (
                <tr key={rowIndex} className={rowIndex % 2 === 0 ? "bg-white" : "bg-stone-50"}>
                  {row.cells?.map((cell, cellIndex) =>
                    rowIndex === 0 ? (
                      <th key={cellIndex} className="px-4 py-3 font-semibold text-brand-black border-b border-stone-200 whitespace-nowrap">
                        {cell}
                      </th>
                    ) : (
                      <td key={cellIndex} className="px-4 py-3 text-gray-700 border-b border-stone-100">
                        {cell}
                      </td>
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ),
    },
  };

  const postUrl = `${SITE_URL}/blog/${slug}`;

  const blogPostingLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.excerpt ?? undefined,
    url: postUrl,
    mainEntityOfPage: postUrl,
    // datePublished + image are REQUIRED for BlogPosting rich results — fall
    // back to the document's creation date and the brand OG card so neither
    // is ever omitted (an unset publishedAt / missing mainImage previously
    // dropped the field and invalidated the item).
    datePublished: post.publishedAt ?? post._createdAt,
    dateModified: post._updatedAt,
    author: post.author
      ? { "@type": "Person", name: post.author.name }
      : { "@type": "Person", name: "Make It Compound" },
    publisher: PUBLISHER_JSONLD,
    image: post.mainImage
      ? urlFor(post.mainImage).width(1200).height(630).auto("format").quality(85).url()
      : `${SITE_URL}/og-image.png`,
  };

  return (
    <>
      {/* ── Hero ── */}
      <div className="relative bg-brand-green dark:bg-pine-deep text-white">
        {post.mainImage ? (
          <>
            <div className="absolute inset-0">
              <Image
                src={urlFor(post.mainImage).width(1400).height(560).auto("format").quality(80).url()}
                alt={post.mainImage.alt ?? post.title}
                fill
                className="object-cover opacity-30"
                priority
                sizes="100vw"
              />
            </div>
            <div className="absolute inset-0 bg-gradient-to-t from-brand-green via-brand-green/70 to-brand-green/40" />
          </>
        ) : null}

        <div className="relative max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24">
          <Link
            href="/blog"
            className="text-gold-light text-sm font-medium hover:text-gold mb-6 inline-block transition-colors"
          >
            ← All Posts
          </Link>

          {/* Categories */}
          {post.categories && post.categories.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-4">
              {post.categories.map((cat) => (
                <span
                  key={cat.title}
                  className="inline-block bg-brand-gold/20 text-brand-gold text-xs font-bold px-3 py-1 rounded-full"
                >
                  {cat.title}
                </span>
              ))}
            </div>
          )}

          <h1 className="text-3xl lg:text-5xl font-bold leading-tight mb-6">
            {post.title}
          </h1>

          {/* Author + date */}
          <div className="flex items-center gap-3">
            {post.author && (
              <>
                <Avatar
                  name={post.author.name}
                  src={
                    post.author.image
                      ? urlFor(post.author.image).width(64).height(64).auto("format").quality(85).url()
                      : undefined
                  }
                  size="sm"
                />
                <div>
                  <p className="text-sm font-semibold text-white">
                    {post.author.name}
                  </p>
                  <p className="text-xs text-white/60">
                    {post.publishedAt && `${formatDate(post.publishedAt)} · `}
                    {Array.isArray(post.body) && post.body.length > 0 && readingTime(post.body)}
                  </p>
                </div>
              </>
            )}
            {!post.author && (
              <p className="text-white/60 text-sm">
                {post.publishedAt && `${formatDate(post.publishedAt)} · `}
                {Array.isArray(post.body) && post.body.length > 0 && readingTime(post.body)}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* ── Content + sidebar ── */}
      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-12 items-start">

            {/* Article */}
            <article>
              {post.excerpt && (
                <p className="text-xl text-gray-600 leading-relaxed mb-10 font-medium border-l-4 border-brand-gold pl-5">
                  {post.excerpt}
                </p>
              )}

              {(post.showDisclaimer ?? true) && (
                <div className="mb-10 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900 leading-relaxed">
                  <p className="font-semibold mb-1">A note before you read</p>
                  <p>This post is for general educational purposes only. It is not personalized financial, investment, or tax advice, and it does not account for your specific situation, goals, or risk tolerance. Investment returns are not guaranteed — any figures shown are hypothetical illustrations, not projections. Consult a qualified financial professional before making investment or tax decisions.</p>
                </div>
              )}

              {hasBody ? (
                <div className="prose prose-lg prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline">
                  <PortableText value={bodyArr} components={portableTextComponents} />
                </div>
              ) : (
                <p className="text-gray-400 italic">This post has no body content yet.</p>
              )}

              {/* Legal disclaimer footer */}
              {(post.showDisclaimer ?? true) && (
                <div className="mt-12 pt-8 border-t border-stone-200 text-xs text-gray-500 leading-relaxed">
                  <p>
                    <span className="font-semibold">Disclaimer: </span>
                    Content on this site is for general educational purposes only and does not constitute financial, investment, legal, or tax advice. Make It Compound LLC is not a registered investment advisor. Always consult a qualified financial professional before making financial decisions.{" "}
                    <TextLink href="/disclaimer" className="text-xs">
                      Learn more
                    </TextLink>
                  </p>
                </div>
              )}

              {/* Related posts — mobile only (sidebar handles lg+) */}
              {related.length > 0 && (
                <div className="lg:hidden mt-10 pt-8 border-t border-stone-200">
                  <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-4">
                    Related Posts
                  </p>
                  <ul className="space-y-4">
                    {related.map((r) => (
                      <li key={r._id}>
                        <Link href={`/blog/${r.slug.current}`} className="group">
                          <h4 className="text-sm font-semibold text-brand-black leading-snug group-hover:text-brand-green transition-colors mb-1">
                            {r.title}
                          </h4>
                          {r.publishedAt && (
                            <p className="text-xs text-gray-400">{formatDate(r.publishedAt)}</p>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Newsletter capture — engaged-reader moment */}
              <div className="mt-12 bg-white rounded-2xl shadow-sm p-6 lg:p-8">
                <NewsletterSignup
                  variant="inline"
                  source="blog"
                  heading="Liked this? Get the next one in your inbox."
                  subheading="Practical money + coaching tips, no spam. Unsubscribe anytime."
                />
              </div>

              {/* Share + back */}
              <div className="mt-12 pt-8 border-t border-stone-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <ShareButtons url={postUrl} title={post.title} />
                <TextLink href="/blog" className="font-semibold text-sm">
                  ← Back to all posts
                </TextLink>
              </div>
            </article>

            {/* Sidebar */}
            <aside className="hidden lg:flex flex-col gap-6">
              {/* Table of contents */}
              <TableOfContents entries={toc} />

              {/* Related posts */}
              {related.length > 0 && (
                <div className="bg-white rounded-2xl p-6 shadow-sm">
                  <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-4">
                    Related Posts
                  </p>
                  <ul className="space-y-4">
                    {related.map((r) => (
                      <li key={r._id}>
                        <Link
                          href={`/blog/${r.slug.current}`}
                          className="block group"
                        >
                          <h4 className="text-sm font-semibold text-brand-black leading-snug group-hover:text-brand-green transition-colors mb-1">
                            {r.title}
                          </h4>
                          {r.publishedAt && (
                            <p className="text-xs text-gray-400">
                              {formatDate(r.publishedAt)}
                            </p>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Try Compound CTA */}
              <div className="bg-white rounded-2xl p-6 shadow-sm border-t-4 border-brand-gold">
                <p className="text-xs font-bold text-brand-gold uppercase tracking-wider mb-2">
                  Try Compound
                </p>
                <h3 className="text-base font-bold text-brand-black leading-snug mb-3">
                  Put what you just read into practice.
                </h3>
                <p className="text-sm text-gray-600 leading-relaxed mb-4">
                  Start a {TRIAL_DAYS}-day free trial of Compound — connect your bank, build a real budget, and watch your numbers come to life.
                </p>
                <Button href="/signup" variant="secondary" size="sm" className="w-full">
                  Try Compound Free
                </Button>
              </div>
            </aside>

          </div>
        </div>
      </div>

      <JsonLd data={blogPostingLd} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
            { "@type": "ListItem", position: 2, name: "Blog", item: `${SITE_URL}/blog` },
            { "@type": "ListItem", position: 3, name: post.title, item: postUrl },
          ],
        }}
      />
    </>
  );
}

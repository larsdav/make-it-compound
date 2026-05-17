import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import PageHero from "@/components/layout/PageHero";
import Avatar from "@/components/ui/Avatar";
import { client, urlFor } from "@/lib/sanity";

export const metadata: Metadata = {
  alternates: { canonical: "/blog" },
  title: "Blog",
  description:
    "Free financial guidance for middle-income families. Practical advice on budgeting, debt payoff, investing, and building wealth — no jargon, no gatekeeping.",
};

export const revalidate = 3600;

interface Category {
  title: string;
}

interface Author {
  name: string;
  image: { asset: { _ref: string } } | null;
}

interface Post {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  excerpt: string | null;
  mainImage: { asset: { _ref: string }; alt?: string } | null;
  categories: Category[] | null;
  author: Author | null;
}

async function getPosts(): Promise<Post[]> {
  if (!process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || process.env.NEXT_PUBLIC_SANITY_PROJECT_ID === "placeholder") {
    return [];
  }
  return client.fetch(
    `*[_type == "post"] | order(publishedAt desc) {
      _id,
      title,
      slug,
      publishedAt,
      excerpt,
      mainImage,
      "categories": categories[]->{ title },
      "author": author->{ name, image }
    }`,
    {},
    { cache: 'force-cache' }
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function CategoryTag({ title }: { title: string }) {
  return (
    <span className="inline-block bg-brand-gold/15 text-brand-black text-xs font-bold px-2.5 py-1 rounded-full">
      {title}
    </span>
  );
}

function PostImagePlaceholder() {
  return (
    <div className="w-full h-full bg-brand-green-light flex items-center justify-center">
      <svg className="w-10 h-10 text-brand-green/30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    </div>
  );
}

export default async function Blog() {
  const posts = await getPosts();
  const [featured, ...rest] = posts as [typeof posts[0], ...typeof posts];

  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Blog"
        headline="Financial Clarity for Real Families"
        subtitle="Practical money advice — no jargon, no gatekeeping, just clear steps you can take today."
      />

      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24">

          {posts.length === 0 ? (
            <div className="text-center py-24 max-w-md mx-auto">
              <p className="text-2xl font-bold text-brand-black mb-3">New posts coming soon.</p>
              <p className="text-slate-500 mb-8 leading-relaxed">
                In the meantime, grab the free Family Budget Starter Kit — it&apos;s the same framework I use with coaching clients.
              </p>
              <Link
                href="/free-budget-kit"
                className="inline-block bg-brand-gold text-brand-black font-bold px-7 py-3.5 rounded-2xl hover:bg-amber-400 transition-colors text-sm"
              >
                Get the Free Kit →
              </Link>
            </div>
          ) : (
            <>
              {/* ── Featured post ── */}
              <Link
                href={`/blog/${featured.slug.current}`}
                className="group block bg-white rounded-3xl overflow-hidden shadow-sm hover:shadow-md transition-shadow mb-16"
              >
                <div className="grid grid-cols-1 lg:grid-cols-2">
                  {/* Image */}
                  <div className="relative aspect-[16/9] lg:aspect-auto lg:min-h-[340px]">
                    {featured.mainImage ? (
                      <Image
                        src={urlFor(featured.mainImage).width(900).height(600).auto("format").quality(80).url()}
                        alt={featured.mainImage.alt ?? featured.title}
                        fill
                        className="object-cover"
                        priority
                        sizes="(max-width: 1024px) 100vw, 50vw"
                      />
                    ) : (
                      <PostImagePlaceholder />
                    )}
                  </div>

                  {/* Copy */}
                  <div className="p-8 lg:p-12 flex flex-col justify-center">
                    <div className="flex items-center gap-3 mb-4">
                      <span className="text-xs font-bold text-brand-gold uppercase tracking-wider">
                        Featured Post
                      </span>
                      {featured.categories?.[0] && (
                        <CategoryTag title={featured.categories[0].title} />
                      )}
                    </div>
                    <h2 className="text-2xl lg:text-3xl font-bold text-brand-black leading-snug mb-3 group-hover:text-brand-green transition-colors">
                      {featured.title}
                    </h2>
                    {featured.excerpt && (
                      <p className="text-slate-600 leading-relaxed mb-6 line-clamp-3">
                        {featured.excerpt}
                      </p>
                    )}
                    <div className="flex items-center gap-3 mt-auto">
                      {featured.author && (
                        <Avatar name={featured.author.name} size="sm" />
                      )}
                      <div>
                        {featured.author && (
                          <p className="text-sm font-semibold text-brand-black">
                            {featured.author.name}
                          </p>
                        )}
                        {featured.publishedAt && (
                          <p className="text-xs text-slate-400">
                            {formatDate(featured.publishedAt)}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </Link>

              {/* ── Lead magnet band ── */}
              <div className="bg-brand-green rounded-3xl p-8 lg:p-10 mb-16 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
                <div>
                  <p className="text-brand-gold font-bold text-xs uppercase tracking-wider mb-1">
                    Free Download
                  </p>
                  <h3 className="text-xl font-bold text-white leading-snug">
                    The Family Budget Starter Kit
                  </h3>
                  <p className="text-white/70 text-sm mt-1">
                    The exact framework I use with coaching clients. Free.
                  </p>
                </div>
                <Link
                  href="/free-budget-kit"
                  className="shrink-0 inline-block bg-brand-gold text-brand-black font-bold px-7 py-3.5 rounded-xl hover:bg-amber-400 transition-colors text-sm whitespace-nowrap"
                >
                  Get the Kit →
                </Link>
              </div>

              {/* ── Post grid ── */}
              {rest.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {rest.map(({ _id, title, slug, publishedAt, excerpt, mainImage, categories, author }) => (
                    <Link
                      key={_id}
                      href={`/blog/${slug.current}`}
                      className="group block bg-white rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow flex flex-col"
                    >
                      {/* Cover */}
                      <div className="relative aspect-[16/9]">
                        {mainImage ? (
                          <Image
                            src={urlFor(mainImage).width(600).height(338).auto("format").quality(80).url()}
                            alt={mainImage.alt ?? title}
                            fill
                            sizes="(max-width: 768px) 100vw, (max-width: 1024px) 50vw, 33vw"
                            className="object-cover"
                          />
                        ) : (
                          <PostImagePlaceholder />
                        )}
                      </div>

                      {/* Content */}
                      <div className="p-6 flex flex-col flex-1">
                        <div className="flex items-center gap-2 mb-3">
                          {categories?.[0] && (
                            <CategoryTag title={categories[0].title} />
                          )}
                          {publishedAt && (
                            <span className="text-xs text-slate-400">
                              {formatDate(publishedAt)}
                            </span>
                          )}
                        </div>
                        <h3 className="font-bold text-brand-black leading-snug mb-2 group-hover:text-brand-green transition-colors">
                          {title}
                        </h3>
                        {excerpt && (
                          <p className="text-sm text-slate-600 leading-relaxed line-clamp-3 flex-1 mb-4">
                            {excerpt}
                          </p>
                        )}
                        {author && (
                          <div className="flex items-center gap-2 mt-auto pt-4 border-t border-stone-100">
                            <Avatar name={author.name} size="sm" />
                            <span className="text-xs font-medium text-slate-500">
                              {author.name}
                            </span>
                          </div>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

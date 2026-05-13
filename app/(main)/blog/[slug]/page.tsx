import { notFound } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { PortableText } from "@portabletext/react";
import { client, urlFor } from "@/lib/sanity";
import Button from "@/components/ui/Button";

interface Post {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  mainImage: { asset: { _ref: string }; alt?: string } | null;
  excerpt: string | null;
  body: unknown[] | null;
}

async function getPost(slug: string): Promise<Post | null> {
  return client.fetch(
    `*[_type == "post" && slug.current == $slug][0] {
      _id,
      title,
      slug,
      publishedAt,
      mainImage,
      excerpt,
      body
    }`,
    { slug },
    { next: { revalidate: 60 } }
  );
}

export async function generateStaticParams() {
  const slugs: { slug: { current: string } }[] = await client.fetch(
    `*[_type == "post"]{ slug }`
  );
  return slugs.map(({ slug }) => ({ slug: slug.current }));
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function SidebarLeadMagnet() {
  return (
    <div className="bg-brand-green rounded-2xl p-6 text-white sticky top-24">
      <p className="text-brand-gold font-bold text-xs uppercase tracking-widest mb-2">
        Free Download
      </p>
      <h3 className="text-lg font-bold leading-snug mb-3">
        The Family Budget Starter Kit
      </h3>
      <p className="text-white/75 text-sm leading-relaxed mb-5">
        The exact framework we use to help families take control of their money — budget template, debt planner, and savings tracker included.
      </p>
      <Button href="/free-budget-kit" variant="primary" size="sm" className="w-full">
        Get the Free Kit
      </Button>
    </div>
  );
}

function InlineCTA() {
  return (
    <div className="not-prose my-8 bg-brand-green-light border-l-4 border-brand-gold rounded-r-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <p className="text-slate-700 font-medium leading-snug">
        Enjoying this? Grab the free Family Budget Starter Kit and put it into practice today.
      </p>
      <Link
        href="/free-budget-kit"
        className="shrink-0 inline-block bg-brand-gold text-brand-black text-sm font-bold px-5 py-2.5 rounded-xl hover:bg-amber-400 transition-colors"
      >
        Download Free Kit
      </Link>
    </div>
  );
}

export default async function BlogPost({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = await getPost(slug);

  if (!post) notFound();

  const bodyArr = (post.body ?? []) as Parameters<typeof PortableText>[0]["value"];
  const firstChunk = Array.isArray(bodyArr) ? bodyArr.slice(0, 3) : [];
  const restChunk = Array.isArray(bodyArr) ? bodyArr.slice(3) : bodyArr;
  const hasBody = Array.isArray(bodyArr) ? bodyArr.length > 0 : !!bodyArr;

  return (
    <>
      {/* ── Hero ── */}
      <div className="bg-brand-green text-white py-14 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Link
            href="/blog"
            className="text-brand-gold text-sm font-medium hover:text-amber-300 mb-6 inline-block transition-colors"
          >
            ← All Posts
          </Link>
          <h1 className="text-4xl lg:text-5xl font-bold leading-tight mb-4">
            {post.title}
          </h1>
          {post.publishedAt && (
            <p className="text-white/60 text-sm">{formatDate(post.publishedAt)}</p>
          )}
        </div>
      </div>

      {/* ── Main image ── */}
      {post.mainImage && (
        <div className="relative w-full max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 -mt-6 mb-0">
          <div className="relative aspect-[16/9] rounded-2xl overflow-hidden shadow-xl">
            <Image
              src={urlFor(post.mainImage).width(1200).height(675).url()}
              alt={post.mainImage.alt ?? post.title}
              fill
              className="object-cover"
              priority
            />
          </div>
        </div>
      )}

      {/* ── Content + sidebar ── */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-12 items-start">

          {/* Article */}
          <article>
            {post.excerpt && (
              <p className="text-xl text-slate-600 leading-relaxed mb-10 font-medium border-l-4 border-brand-gold pl-5">
                {post.excerpt}
              </p>
            )}

            {hasBody ? (
              <>
                <div className="prose prose-lg prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline">
                  <PortableText value={firstChunk} />
                </div>

                {/* ── Inline lead magnet CTA ── */}
                {firstChunk.length > 0 && <InlineCTA />}

                <div className="prose prose-lg prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline">
                  <PortableText value={restChunk} />
                </div>
              </>
            ) : (
              <p className="text-slate-400 italic">This post has no body content yet.</p>
            )}

            <div className="mt-16 pt-8 border-t border-stone-100 flex items-center justify-between">
              <Link
                href="/blog"
                className="text-brand-green font-semibold text-sm hover:text-brand-gold transition-colors"
              >
                ← Back to all posts
              </Link>
              <Button href="/book" variant="primary" size="sm">
                Book a Free Call
              </Button>
            </div>
          </article>

          {/* Sidebar */}
          <aside className="hidden lg:block">
            <SidebarLeadMagnet />
          </aside>

        </div>
      </div>
    </>
  );
}

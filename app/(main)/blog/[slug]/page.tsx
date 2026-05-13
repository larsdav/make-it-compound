import { notFound } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { PortableText } from "@portabletext/react";
import { client, urlFor } from "@/lib/sanity";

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

export default async function BlogPost({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = await getPost(slug);

  if (!post) notFound();

  return (
    <>
      <div className="bg-slate-900 text-white py-14 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <Link
            href="/blog"
            className="text-emerald-400 text-sm font-medium hover:text-emerald-300 mb-6 inline-block"
          >
            ← All Posts
          </Link>
          <h1 className="text-4xl lg:text-5xl font-extrabold leading-tight mb-4">
            {post.title}
          </h1>
          {post.publishedAt && (
            <p className="text-slate-400 text-sm">
              {formatDate(post.publishedAt)}
            </p>
          )}
        </div>
      </div>

      {post.mainImage && (
        <div className="relative w-full max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 -mt-6">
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

      <article className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {post.excerpt && (
          <p className="text-xl text-slate-600 leading-relaxed mb-10 font-medium border-l-4 border-emerald-500 pl-5">
            {post.excerpt}
          </p>
        )}

        {post.body && post.body.length > 0 ? (
          <div className="prose prose-lg prose-slate max-w-none prose-headings:font-extrabold prose-a:text-emerald-600 prose-a:no-underline hover:prose-a:underline">
            <PortableText value={post.body as Parameters<typeof PortableText>[0]["value"]} />
          </div>
        ) : (
          <p className="text-slate-400 italic">This post has no body content yet.</p>
        )}

        <div className="mt-16 pt-8 border-t border-slate-100 flex items-center justify-between">
          <Link
            href="/blog"
            className="text-emerald-600 font-semibold text-sm hover:text-emerald-700"
          >
            ← Back to all posts
          </Link>
          <Link
            href="/book"
            className="bg-emerald-600 text-white px-5 py-2.5 rounded-lg text-sm font-semibold hover:bg-emerald-700 transition-colors"
          >
            Book a Free Call
          </Link>
        </div>
      </article>
    </>
  );
}

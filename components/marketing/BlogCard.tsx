/**
 * Presentational blog-card pieces shared by the server `/blog` page (featured
 * card) and the client-side infinite-scroll grid (`BlogPostGrid`). No
 * "use client" — these are pure/presentational (only `urlFor` + next/image,
 * both client-safe) so the same components render in the server tree and the
 * client tree without duplication.
 *
 * Marketing surface: light-only by design (no `dark:` variants), brand tokens.
 */

import Link from "next/link";
import Image from "next/image";
import Avatar from "@/components/ui/Avatar";
import { urlFor } from "@/lib/sanity";
import type { BlogPost } from "@/lib/blog/posts";

export function formatPostDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export function CategoryTag({ title }: { title: string }) {
  return (
    <span className="inline-block bg-brand-gold/15 text-brand-black text-xs font-bold px-2.5 py-1 rounded-full">
      {title}
    </span>
  );
}

export function PostImagePlaceholder() {
  return (
    <div className="w-full h-full bg-brand-green-light flex items-center justify-center">
      <svg className="w-10 h-10 text-brand-green/30" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    </div>
  );
}

/** One grid card. `eager` gives the first row real priority; later cards
 *  (loaded on scroll) lazy-load their cover. */
export function PostCard({ post, eager = false }: { post: BlogPost; eager?: boolean }) {
  const { title, slug, publishedAt, excerpt, mainImage, categories, author } = post;
  return (
    <Link
      href={`/blog/${slug.current}`}
      className="group bg-white rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow flex flex-col"
    >
      <div className="relative aspect-[16/9]">
        {mainImage ? (
          <Image
            src={urlFor(mainImage).width(600).height(338).auto("format").quality(80).url()}
            alt={mainImage.alt ?? title}
            fill
            sizes="(max-width: 768px) 100vw, (max-width: 1024px) 50vw, 33vw"
            className="object-cover"
            loading={eager ? "eager" : "lazy"}
          />
        ) : (
          <PostImagePlaceholder />
        )}
      </div>

      <div className="p-6 flex flex-col flex-1">
        <div className="flex items-center gap-2 mb-3">
          {categories?.[0] && <CategoryTag title={categories[0].title} />}
          {publishedAt && (
            <span className="text-xs text-gray-400">{formatPostDate(publishedAt)}</span>
          )}
        </div>
        <h3 className="font-bold text-brand-black leading-snug mb-2 group-hover:text-brand-green transition-colors">
          {title}
        </h3>
        {excerpt && (
          <p className="text-sm text-gray-600 leading-relaxed line-clamp-3 flex-1 mb-4">
            {excerpt}
          </p>
        )}
        {author && (
          <div className="flex items-center gap-2 mt-auto pt-4 border-t border-stone-100">
            <Avatar name={author.name} size="sm" />
            <span className="text-xs font-medium text-gray-500">{author.name}</span>
          </div>
        )}
      </div>
    </Link>
  );
}

/** Wireframe of a grid card — shown while the next page loads (platform rule:
 *  skeleton, never a spinner; realistic card shape so content fills in). */
export function PostCardSkeleton() {
  return (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm flex flex-col" aria-hidden>
      <div className="aspect-[16/9] bg-brand-green-light animate-pulse" />
      <div className="p-6 flex flex-col flex-1">
        <div className="flex items-center gap-2 mb-3">
          <div className="h-5 w-20 rounded-full bg-stone-100 animate-pulse" />
        </div>
        <div className="h-4 w-11/12 rounded bg-stone-100 animate-pulse mb-2" />
        <div className="h-4 w-3/4 rounded bg-stone-100 animate-pulse mb-4" />
        <div className="h-3 w-full rounded bg-stone-50 animate-pulse mb-1.5" />
        <div className="h-3 w-5/6 rounded bg-stone-50 animate-pulse" />
        <div className="flex items-center gap-2 mt-auto pt-4 border-t border-stone-100">
          <div className="h-8 w-8 rounded-full bg-stone-100 animate-pulse" />
          <div className="h-3 w-24 rounded bg-stone-100 animate-pulse" />
        </div>
      </div>
    </div>
  );
}

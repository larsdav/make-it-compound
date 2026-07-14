"use client";

/**
 * Infinite-scroll blog grid. The server renders the featured post + the first
 * page of cards (SEO + instant paint); this component owns the grid from there
 * and fetches the next page from `/api/blog/posts` as the reader nears the
 * bottom (IntersectionObserver on a sentinel), appending into the SAME grid so
 * rows stay aligned.
 *
 * Degrades cleanly: no observer support / JS disabled → the initial page is
 * still fully rendered and the "Load more" button (also the error-retry) works
 * without the observer. When every post is loaded the sentinel unmounts so the
 * footer/newsletter band stays reachable — no endless scroll trap.
 *
 * Marketing surface: light-only, brand tokens. Loading uses skeleton cards
 * (platform rule: never a spinner at the list level).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { PostCard, PostCardSkeleton } from "@/components/marketing/BlogCard";
import { BLOG_PAGE_SIZE, type BlogPost } from "@/lib/blog/posts";

interface Props {
  /** Grid posts already rendered server-side (everything after the featured). */
  initialPosts: BlogPost[];
  /** Absolute index (over the full newest-first list) where the NEXT fetch
   *  starts = 1 featured + initialPosts.length. */
  nextOffset: number;
  /** Total published posts (incl. the featured) — the stop condition. */
  total: number;
}

type Status = "idle" | "loading" | "error";

export default function BlogPostGrid({ initialPosts, nextOffset, total }: Props) {
  const [posts, setPosts] = useState<BlogPost[]>(initialPosts);
  const [offset, setOffset] = useState(nextOffset);
  const [status, setStatus] = useState<Status>("idle");
  const [hasMore, setHasMore] = useState(total > nextOffset);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // Guards against the observer firing a second load before the first resolves.
  const loadingRef = useRef(false);
  // Track seen ids so a Sanity insert between pages (shifting the window)
  // can't surface a duplicate card.
  const seenRef = useRef<Set<string>>(new Set(initialPosts.map((p) => p._id)));

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setStatus("loading");
    try {
      const res = await fetch(`/api/blog/posts?offset=${offset}&limit=${BLOG_PAGE_SIZE}`);
      if (!res.ok) throw new Error(`blog_posts_${res.status}`);
      const json = (await res.json()) as { posts: BlogPost[]; hasMore: boolean };
      const fresh = json.posts.filter((p) => !seenRef.current.has(p._id));
      fresh.forEach((p) => seenRef.current.add(p._id));
      setPosts((prev) => [...prev, ...fresh]);
      setOffset((prev) => prev + json.posts.length);
      setHasMore(json.hasMore && offset + json.posts.length < total);
      setStatus("idle");
    } catch {
      setStatus("error");
    } finally {
      loadingRef.current = false;
    }
  }, [offset, hasMore, total]);

  // Auto-load when the sentinel scrolls into view (200px early). Paused while
  // loading or in an error state (the retry button takes over then).
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || status !== "idle") return;
    if (typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore();
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, hasMore, status]);

  return (
    <>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {posts.map((post) => (
          <PostCard key={post._id} post={post} />
        ))}
        {status === "loading" &&
          Array.from({ length: Math.min(BLOG_PAGE_SIZE, Math.max(1, total - posts.length - 1)) }).map(
            (_, i) => <PostCardSkeleton key={`sk-${i}`} />,
          )}
      </div>

      {hasMore && (
        <div ref={sentinelRef} className="mt-10 flex flex-col items-center">
          {status === "error" ? (
            <>
              <p className="text-sm text-gray-500 mb-3">
                Couldn&apos;t load more posts.
              </p>
              <button
                type="button"
                onClick={loadMore}
                className="inline-block bg-brand-green text-white font-bold px-6 py-3 rounded-xl hover:bg-emerald-800 transition-colors text-sm min-h-[44px]"
              >
                Try again
              </button>
            </>
          ) : (
            // Visible affordance + no-JS/observer fallback. Auto-load hides it
            // behind the skeletons while a fetch is in flight.
            status === "idle" && (
              <button
                type="button"
                onClick={loadMore}
                className="inline-block border-2 border-brand-green text-brand-green font-bold px-6 py-3 rounded-xl hover:bg-brand-green hover:text-white transition-colors text-sm min-h-[44px]"
              >
                Load more articles
              </button>
            )
          )}
        </div>
      )}
    </>
  );
}

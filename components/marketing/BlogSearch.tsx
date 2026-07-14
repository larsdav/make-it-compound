"use client";

/**
 * Semantic search + "ask the blog" for /blog (2026-07-14).
 *
 * Two consumers of the compound-content index:
 *   • GET /api/search — debounced (350ms, 3-char min) chunk-level semantic
 *     search; results show the best-matching passage (`snippet`) so visitors
 *     see WHY a post matched.
 *   • POST /api/search/answer — RAG answer with source citations. Explicitly
 *     user-triggered (Enter or the Ask button) — NEVER fired per keystroke;
 *     each call is an LLM invocation.
 *
 * Marketing surface: light-only by design, brand tokens only, skeleton
 * loading states per the platform rule. All failure modes degrade to plain
 * results or the browsable post grid — search being down never blocks the
 * page.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";

interface SearchResult {
  documentId: string;
  title: string;
  slug: string;
  type: "blog_post" | "resource" | "course";
  locked: boolean;
  snippet?: string;
}

interface AnswerState {
  status: "idle" | "loading" | "done" | "error";
  answer: string | null;
  sources: Array<{ title: string; slug: string }>;
}

/** help/ slugs (indexed help-center articles, type "resource") live at
 *  /help/<slug>; everything else is a blog post at /blog/<slug>. */
function contentHref(slug: string): string {
  return slug.startsWith("help/") ? `/${slug}` : `/blog/${slug}`;
}

type Status = "idle" | "loading" | "done" | "error";

const MIN_QUERY = 3;
const MIN_ASK_QUERY = 8;
const DEBOUNCE_MS = 350;

/** Idle-state discoverability chips (2026-07-14) — shown only while the box
 *  is empty. Question-form chips (ending "?") also trigger the "Ask" RAG
 *  flow, not just the debounced list search — see `handleChipClick`. */
const EXAMPLE_QUERIES = [
  "how do sinking funds work?",
  "debt avalanche vs snowball",
  "budgeting as a couple",
];

export default function BlogSearch() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [ask, setAsk] = useState<AnswerState>({ status: "idle", answer: null, sources: [] });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);
  // Set by a question-form example chip right before its `setQuery` call —
  // consumed inside the effect below (AFTER the abort/reset it already does
  // on every query change) so the auto-triggered Ask request never races
  // with, and gets immediately aborted by, that reset.
  const pendingAskRef = useRef(false);

  const canAsk = query.trim().length >= MIN_ASK_QUERY && query.trim().split(/\s+/).length >= 3;

  async function runAsk() {
    const q = query.trim();
    if (!canAsk || ask.status === "loading") return;
    askAbortRef.current?.abort();
    const controller = new AbortController();
    askAbortRef.current = controller;
    setAsk({ status: "loading", answer: null, sources: [] });
    try {
      const res = await fetch("/api/search/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`answer_${res.status}`);
      const json = (await res.json()) as { answer: string | null; sources: AnswerState["sources"] };
      setAsk({ status: "done", answer: json.answer, sources: json.sources });
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setAsk({ status: "error", answer: null, sources: [] });
    }
  }

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    abortRef.current?.abort();
    askAbortRef.current?.abort();
    setAsk({ status: "idle", answer: null, sources: [] });

    const q = query.trim();
    if (q.length < MIN_QUERY) {
      setStatus("idle");
      setResults([]);
      pendingAskRef.current = false;
      return;
    }

    setStatus("loading");
    timerRef.current = setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`search_${res.status}`);
        const json = (await res.json()) as { results: SearchResult[] };
        setResults(json.results.filter((r) => r.type === "blog_post" || r.type === "resource"));
        setStatus("done");
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setStatus("error");
      }
    }, DEBOUNCE_MS);

    if (pendingAskRef.current) {
      pendingAskRef.current = false;
      void runAsk();
    }

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  /** A question-form example chip fills the box and auto-asks. */
  function handleChipClick(example: string) {
    pendingAskRef.current = example.trim().endsWith("?");
    setQuery(example);
  }

  return (
    <div className="max-w-2xl mx-auto mb-12 lg:mb-16" role="search">
      <label htmlFor="blog-search" className="sr-only">
        Search articles or ask a question
      </label>
      <div className="relative">
        <svg
          className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400"
          fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
        </svg>
        <input
          id="blog-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void runAsk(); } }}
          placeholder='Search or ask — try "how do sinking funds work?"'
          autoComplete="off"
          className="w-full rounded-full border border-stone-200 bg-white pl-12 pr-24 py-3.5 text-brand-black placeholder:text-gray-400 shadow-sm focus:outline-none focus:ring-2 focus:ring-brand-green/30 focus:border-brand-green transition-shadow"
        />
        {canAsk && (
          <button
            type="button"
            onClick={() => void runAsk()}
            disabled={ask.status === "loading"}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-brand-green hover:bg-brand-green/90 disabled:opacity-60 text-white text-sm font-bold px-4 py-1.5 transition-colors"
          >
            Ask
          </button>
        )}
      </div>

      {/* ── Idle discoverability chips — empty box only ── */}
      {query.length === 0 && (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {EXAMPLE_QUERIES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => handleChipClick(ex)}
              className="px-3 py-1.5 rounded-full text-xs font-medium bg-stone-100 text-gray-600 hover:bg-brand-green/10 hover:text-brand-green transition-colors"
            >
              {ex}
            </button>
          ))}
        </div>
      )}

      {/* ── Answer card ── */}
      {ask.status !== "idle" && (
        <div className="mt-3 rounded-2xl bg-white border border-stone-100 shadow-sm p-5" aria-live="polite">
          {ask.status === "loading" && (
            <div className="space-y-3" aria-busy aria-label="Finding an answer">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" tone="subtle" />
              <Skeleton className="h-4 w-2/3" tone="subtle" />
            </div>
          )}
          {ask.status === "error" && (
            <p className="text-sm text-gray-500">
              Couldn&apos;t get an answer right now — the matching articles below still have you covered.
            </p>
          )}
          {ask.status === "done" && (
            ask.answer ? (
              <>
                <p className="text-xs font-bold text-gold-deep uppercase tracking-wider mb-2">
                  From our blog
                </p>
                <p className="text-sm text-brand-black leading-relaxed">{ask.answer}</p>
                {ask.sources.length > 0 && (
                  <p className="mt-3 text-xs text-gray-500">
                    Sources:{" "}
                    {ask.sources.map((s, i) => (
                      <span key={s.slug}>
                        {i > 0 && " · "}
                        <Link href={contentHref(s.slug)} className="text-brand-green hover:underline font-medium">
                          {s.title}
                        </Link>
                      </span>
                    ))}
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-gray-500">
                Our articles don&apos;t cover that directly yet — the closest matches are below.
              </p>
            )
          )}
        </div>
      )}

      {/* ── Result list ── */}
      {status !== "idle" && (
        <div
          className="mt-3 rounded-2xl bg-white border border-stone-100 shadow-sm overflow-hidden"
          aria-live="polite"
        >
          {status === "loading" && (
            <div className="p-5 space-y-4" aria-busy aria-label="Searching articles">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-full" tone="subtle" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-5/6" tone="subtle" />
            </div>
          )}

          {status === "error" && (
            <p className="p-5 text-sm text-gray-500">
              Search isn&apos;t available right now — the articles below are still yours to browse.
            </p>
          )}

          {status === "done" && results.length === 0 && (
            <p className="p-5 text-sm text-gray-500">
              No articles match that yet. Try different words, or browse everything below.
            </p>
          )}

          {status === "done" && results.length > 0 && (
            <ul className="divide-y divide-stone-100">
              {results.map((r) => (
                <li key={r.documentId}>
                  <Link
                    href={r.locked ? "/pricing" : contentHref(r.slug)}
                    className="block px-5 py-3.5 hover:bg-brand-cream/60 transition-colors group"
                  >
                    <span className="flex items-center justify-between gap-4">
                      <span className="text-sm font-semibold text-brand-black group-hover:text-brand-green transition-colors leading-snug">
                        {r.title}
                      </span>
                      {r.locked ? (
                        <span className="shrink-0 inline-block bg-brand-gold/15 text-brand-black text-xs font-bold px-2.5 py-1 rounded-full">
                          Members
                        </span>
                      ) : (
                        <svg className="shrink-0 w-4 h-4 text-gray-300 group-hover:text-brand-green transition-colors"
                          fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                        </svg>
                      )}
                    </span>
                    {r.snippet && (
                      <span className="mt-1 block text-xs text-gray-500 leading-relaxed line-clamp-2">
                        {r.snippet}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

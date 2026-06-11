"use client";

/**
 * AI recap callout for the most recent session note on the coach notes page.
 *
 * Lazy-loads GET /api/coach/clients/[clientId]/notes/[noteId]/summary
 * (24h KV-cached server-side). Degrades silently: shimmer while pending,
 * nothing at all when the summary is null or the request fails — the full
 * note below is always the source of truth.
 */

import { useEffect, useState } from "react";
import { SkeletonText } from "@/components/ui/skeleton";
import type { NoteSummaryResponse } from "@/schemas/api/responses";

interface Props {
  clientId: string;
  noteId:   string;
}

export default function NoteSummaryCallout({ clientId, noteId }: Props) {
  const [summary, setSummary] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/coach/clients/${clientId}/notes/${noteId}/summary`, { cache: "no-store" });
        if (!r.ok) return;
        const json = (await r.json()) as NoteSummaryResponse;
        if (!cancelled) setSummary(json.summary);
      } catch {
        // Silent — the full note renders below regardless.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [clientId, noteId]);

  if (loading) {
    return (
      <div className="rounded-xl bg-stone-50 dark:bg-ink-750/40 border border-stone-200/70 dark:border-white/5 p-3 mb-3 space-y-2">
        <SkeletonText className="w-16" tone="subtle" />
        <SkeletonText className="w-full" />
        <SkeletonText className="w-3/4" delay={80} />
      </div>
    );
  }

  if (!summary) return null;

  return (
    <div className="rounded-xl bg-stone-50 dark:bg-ink-750/40 border border-stone-200/70 dark:border-white/5 p-3 mb-3">
      <p className="text-xs font-bold uppercase tracking-wide text-brand-green dark:text-emerald-400 mb-1">Summary</p>
      <p className="text-sm text-gray-700 dark:text-ink-50/80">{summary}</p>
    </div>
  );
}

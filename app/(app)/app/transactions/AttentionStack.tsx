"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

export interface AttentionItem {
  key: string;
  node: ReactNode;
  /**
   * Always render this item in the visible slot regardless of whether it
   * actually renders any content — used for SmartSearchResults, whose
   * content streams in client-side after mount (a `useEffect` fetch), so
   * there's nothing to measure at mount time. Per the priority order, an
   * active search always claims the top slot.
   */
  forceVisible?: boolean;
  /**
   * The server's best guess at whether this item renders content: true =
   * the caller only includes it once it knows (server-side) the item is
   * non-empty, false = definitely empty. Used as the OPTIMISTIC first-paint
   * value so a page whose banners are all server-known collapses to its
   * final layout on the very first render (no stacked hydration flash).
   *
   * It is only a hint, not a guarantee: an item can be server-known
   * non-empty yet render `null` on the client (e.g. SuggestionBanner, whose
   * per-(merchant,category) dismissal lives in localStorage the server can't
   * see; or a ProactiveHint dismissed in-session). After mount we therefore
   * reconcile every item against its actual rendered DOM — see below — so
   * `known` never permanently over- or under-counts. Omit when the caller
   * genuinely can't tell ahead of time (e.g. an item that fetches its own
   * data client-side); it then simply starts empty and fills in on measure.
   */
  known?: boolean;
}

/**
 * Consolidates the transactions page's "attention" banners (smart-search
 * matches, the uncategorized nudge, suggested transfers, the bulk-category
 * suggestion, the low-AI-confidence hint) into a single slot: only the
 * highest-priority item that actually has something to show is visible,
 * with the rest tucked behind a "+N more suggestions" toggle. `items` must
 * already be in priority order.
 *
 * Detection is a two-step: `known` (above) seeds the OPTIMISTIC first paint
 * so server-known banners land collapsed with no hydration flash, then a
 * `useLayoutEffect` measures each wrapper's `childElementCount` (before the
 * browser paints) and a `MutationObserver` keeps that measurement live for
 * the component's lifetime. The observer is what makes the count honest even
 * when a child flips its content AFTER hydration — SuggestionBanner reading
 * its localStorage dismissal via `useSyncExternalStore`, a ProactiveHint
 * dismissed in-session, SmartSearchResults streaming its results in — none
 * of which a one-shot measurement (or a static `known` flag) could catch.
 * The prior version trusted `known` outright and so showed a phantom
 * "+1 more suggestion" whose expansion revealed nothing whenever a
 * server-known banner had been dismissed client-side.
 */
export default function AttentionStack({ items }: { items: AttentionItem[] }) {
  const refs = useRef<Record<string, HTMLDivElement | null>>({});
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Seed from `known` so the first (server) paint is already collapsed for
  // the common all-known case; the layout effect below replaces this with a
  // real DOM measurement on mount and keeps it current thereafter.
  const [nonEmptyKeys, setNonEmptyKeys] = useState<Set<string>>(() => {
    const s = new Set<string>();
    for (const it of items) if (it.known === true) s.add(it.key);
    return s;
  });

  const itemsSig = items.map((it) => it.key).join("|");

  const measure = useCallback(() => {
    setNonEmptyKeys((prev) => {
      const next = new Set<string>();
      for (const it of items) {
        const el = refs.current[it.key];
        // Real content present? A wrapper renders exactly one child element
        // when its item is non-empty, and zero children when the item
        // returned null — the same heuristic the visible/rest split uses.
        if (el) {
          if (el.childElementCount > 0) next.add(it.key);
        } else if (it.known === true) {
          // No wrapper attached yet (shouldn't happen post-mount) — trust the
          // server hint rather than momentarily dropping the item.
          next.add(it.key);
        }
      }
      if (prev.size === next.size && [...next].every((k) => prev.has(k))) return prev;
      return next;
    });
    // Re-measure whenever the item set/order changes (filters change which
    // banners are eligible).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsSig]);

  useLayoutEffect(() => {
    // DOM measurement before paint is the documented useLayoutEffect
    // exception to set-state-in-effect (react.dev: measure layout, then
    // re-render) — the measured collapse must land in the same paint as the
    // first render or every banner visibly flashes then disappears.
    measure();
    const el = containerRef.current;
    if (!el || typeof MutationObserver === "undefined") return;
    // A child can flip null↔content after hydration (localStorage-driven
    // dismissal, in-session dismiss, streamed search results). Watch the
    // subtree so the count/visibility follow — childList only, so our own
    // `hidden` attribute toggles don't re-trigger it (no loop).
    const obs = new MutationObserver(() => measure());
    obs.observe(el, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, [measure]);

  if (items.length === 0) return null;

  const setRef = (key: string) => (el: HTMLDivElement | null) => { refs.current[key] = el; };
  const isNonEmpty = (it: AttentionItem) => nonEmptyKeys.has(it.key);

  const forced = items.find((it) => it.forceVisible);
  const visibleKey = forced ? forced.key : items.find((it) => isNonEmpty(it))?.key;
  const restItems = items.filter((it) => it.key !== visibleKey);
  const restNonEmptyCount = restItems.filter((it) => isNonEmpty(it)).length;

  return (
    <div ref={containerRef} className={visibleKey || restNonEmptyCount > 0 ? "space-y-2" : "hidden"}>
      {items.map((it) => {
        const isVisible =
          it.key === visibleKey ||
          (expanded && it.key !== visibleKey && isNonEmpty(it));
        return (
          <div key={it.key} ref={setRef(it.key)} hidden={!isVisible}>
            {it.node}
          </div>
        );
      })}
      {restNonEmptyCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="text-xs font-medium text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 underline-offset-2 hover:underline"
        >
          {expanded ? "Show less" : `+${restNonEmptyCount} more suggestion${restNonEmptyCount === 1 ? "" : "s"}`}
        </button>
      )}
    </div>
  );
}

"use client";

import { useLayoutEffect, useRef, useState } from "react";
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
   * Set when the caller already knows (server-side) whether this item
   * renders any content — true = definitely non-empty, false = definitely
   * empty. When set, this item is trusted outright and skips the DOM
   * measurement pass entirely, so there's no hydration flash for it even on
   * the very first render. Omit only when the caller genuinely can't tell
   * ahead of time (currently just SuggestedTransfersCard, which fetches its
   * own data client-side) — those items fall back to the
   * measure-before-paint behavior described below.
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
 * Detection: most items' visibility is decided server-side (the caller only
 * includes them in `items` when their own render condition holds, and passes
 * `known: true`) — those are trusted immediately, no DOM measurement, no
 * hydration flash, first paint already correct. Only items whose emptiness
 * genuinely can't be known ahead of time (`known` omitted — currently just
 * SuggestedTransfersCard, which fetches its own data client-side) fall back
 * to a `useLayoutEffect` measurement of their wrapper's `childElementCount`
 * (before the browser paints). Before that first measurement of any unknown
 * items (initial paint / no-JS), every item — known and unknown alike —
 * renders stacked, as it did before this consolidation: a brief, harmless
 * progressive-enhancement flash rather than a functional regression. When
 * every item is `known` (or there are no items), there is nothing to measure
 * and the stack collapses to its final layout on the very first render.
 */
export default function AttentionStack({ items }: { items: AttentionItem[] }) {
  const refs = useRef<Record<string, HTMLDivElement | null>>({});
  const unknownItems = items.filter((it) => it.known === undefined);
  // Nothing left to measure (every item already tells us known/unknown up
  // front) — skip the measurement pass and its first-paint flash entirely.
  const [measured, setMeasured] = useState(unknownItems.length === 0);
  const [measuredNonEmptyKeys, setMeasuredNonEmptyKeys] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    if (unknownItems.length === 0) return;
    const set = new Set<string>();
    for (const it of unknownItems) {
      const el = refs.current[it.key];
      if (el && el.childElementCount > 0) set.add(it.key);
    }
    // DOM measurement before paint is the documented useLayoutEffect
    // exception to set-state-in-effect (react.dev: measure layout, then
    // re-render) — the measured collapse must land in the same paint as the
    // stacked first render or every banner visibly flashes then disappears.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMeasuredNonEmptyKeys(set);
    setMeasured(true);
    // Re-measure whenever the unknown-item set/order changes (e.g. filters
    // change which banners are eligible).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unknownItems.map((it) => it.key).join("|")]);

  if (items.length === 0) return null;

  const setRef = (key: string) => (el: HTMLDivElement | null) => { refs.current[key] = el; };
  // known:true is trusted outright; known:false is trusted empty outright;
  // known:undefined falls back to the measured result (only meaningful once
  // `measured` is true).
  const isNonEmpty = (it: AttentionItem) => it.known ?? measuredNonEmptyKeys.has(it.key);

  if (!measured) {
    return (
      <div className="space-y-3">
        {items.map((it) => (
          <div key={it.key} ref={setRef(it.key)}>{it.node}</div>
        ))}
      </div>
    );
  }

  const forced = items.find((it) => it.forceVisible);
  const visibleKey = forced ? forced.key : items.find((it) => isNonEmpty(it))?.key;
  const restItems = items.filter((it) => it.key !== visibleKey);
  const restNonEmptyCount = restItems.filter((it) => isNonEmpty(it)).length;

  return (
    <div className={visibleKey || restNonEmptyCount > 0 ? "space-y-2" : "hidden"}>
      {items.map((it) => {
        const isVisible = it.key === visibleKey || (expanded && restItems.some((r) => r.key === it.key));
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

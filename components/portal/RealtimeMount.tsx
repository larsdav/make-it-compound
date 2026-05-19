"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { useRouter } from "next/navigation";

interface Props {
  /**
   * The tables this page wants to refresh on. The mount only fires
   * `router.refresh()` when the server-pushed invalidate message includes
   * one of these. Pages with two tables overlap fine — the debounced
   * refresh collapses bursts (a Plaid sync that writes 200 rows fires once,
   * not 200 times).
   */
  tables: ReadonlyArray<string>;
  /** Override the burst debounce (default 500ms). */
  debounceMs?: number;
}

/**
 * Live-update mount. Subscribes to the `mic:invalidate` window event
 * dispatched by `useNotificationStream` (the notifications WebSocket) and
 * calls `router.refresh()` when any matching table changes server-side.
 *
 * Drop it at the bottom of a server-rendered page:
 *
 *     <RealtimeMount tables={["transactions", "accounts"]} />
 *
 * The hook inherits user isolation from the WebSocket (the DO is keyed by
 * idFromName(userId)), so a user never sees another user's invalidations.
 */
export default function RealtimeMount({ tables, debounceMs = 500 }: Props) {
  const router = useRouter();
  const tablesRef = useRef(tables);
  // Keep the ref pointing at the latest `tables` prop without writing
  // during render (React 19 lint flags ref writes in the render body).
  useLayoutEffect(() => {
    tablesRef.current = tables;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    function onInvalidate(event: Event) {
      const detail = (event as CustomEvent<{ tables: string[] }>).detail;
      const hit = detail?.tables?.some((t) => tablesRef.current.includes(t));
      if (!hit) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        router.refresh();
      }, debounceMs);
    }

    window.addEventListener("mic:invalidate", onInvalidate);
    return () => {
      window.removeEventListener("mic:invalidate", onInvalidate);
      if (timer) clearTimeout(timer);
    };
  }, [router, debounceMs]);

  return null;
}

"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { RealtimeChannel } from "@supabase/supabase-js";

/**
 * Subscribe to Postgres-changes events on one or more Supabase tables and
 * trigger `router.refresh()` when any change lands. This pushes the page
 * back through the Server Component pipeline so the user sees fresh data
 * without a manual reload.
 *
 *   • Each table change is debounced — a burst of inserts (e.g. a Plaid
 *     sync writing 200 transactions in 2 seconds) results in ONE refresh,
 *     not 200. Default debounce: 500ms.
 *   • The channel auto-unsubscribes on unmount.
 *   • RLS applies — the realtime service only delivers rows the JWT can
 *     read, so cross-user leakage is impossible.
 *   • Subscriptions only mount when `enabled !== false` so callers can
 *     conditionally turn them off (e.g. during onboarding).
 *
 * USAGE:
 *
 *   useRealtimeRefresh({ tables: ["transactions", "accounts"] });
 *
 * Pass the tables you want this page to react to. Mount it from any client
 * component on the page — typically a thin `<RealtimeMount>` wrapper at
 * the bottom of a server-rendered page.
 */

export interface UseRealtimeRefreshOptions {
  /** Table names in the public schema. */
  tables:  readonly string[];
  /** Set to false to disable (e.g. while a modal is open). Default true. */
  enabled?: boolean;
  /** Debounce window in ms. Default 500. */
  debounceMs?: number;
}

export function useRealtimeRefresh({
  tables,
  enabled    = true,
  debounceMs = 500,
}: UseRealtimeRefreshOptions): void {
  const router       = useRouter();
  const timeoutRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelsRef  = useRef<RealtimeChannel[]>([]);

  // Stable key so callers can pass an inline array literal without
  // unmount/remount churn between renders. Extracted to a variable so
  // react-hooks/exhaustive-deps can statically verify the dependency list.
  const tablesKey = tables.join(",");

  useEffect(() => {
    if (!enabled || tables.length === 0) return;

    const supabase = createClient();
    const channels: RealtimeChannel[] = [];

    const scheduleRefresh = () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => {
        router.refresh();
        timeoutRef.current = null;
      }, debounceMs);
    };

    for (const table of tables) {
      // One channel per table. Filters '*' captures INSERT/UPDATE/DELETE.
      // RLS on the row controls what reaches the client; the publication in
      // migration 0022 controls which tables are eligible.
      const channel = supabase
        .channel(`realtime:${table}`)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .on("postgres_changes" as any, { event: "*", schema: "public", table }, scheduleRefresh)
        .subscribe();
      channels.push(channel);
    }
    channelsRef.current = channels;

    return () => {
      // Cleanup both: the pending refresh AND the subscriptions.
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      for (const channel of channels) {
        void supabase.removeChannel(channel);
      }
      channelsRef.current = [];
    };
    // `tables` itself is omitted — tablesKey is the stable proxy for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, debounceMs, router, tablesKey]);
}

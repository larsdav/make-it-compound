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
 *   • Subscriptions only mount when `enabled !== false`.
 *
 * USAGE:
 *
 *   // Shorthand — subscribe to all events on the table; RLS still applies
 *   useRealtimeRefresh({ tables: ["transactions", "accounts"] });
 *
 *   // Filtered — server-side filter narrows the broadcast itself,
 *   // reducing bandwidth at scale
 *   useRealtimeRefresh({ tables: [
 *     { table: "transactions", filter: `user_id=eq.${userId}` },
 *   ]});
 */

/**
 * Per-table subscription config. A plain string is shorthand for "subscribe
 * to all rows in this table" — RLS still applies. The object form lets you
 * pass a server-side filter so the broadcast is scoped before it leaves
 * Postgres. Use the filtered form on high-traffic tables (transactions).
 */
export type RealtimeTable =
  | string
  | { table: string; filter?: string };

export interface UseRealtimeRefreshOptions {
  tables:      readonly RealtimeTable[];
  enabled?:    boolean;
  debounceMs?: number;
}

function normalize(t: RealtimeTable): { table: string; filter?: string } {
  return typeof t === "string" ? { table: t } : t;
}

export function useRealtimeRefresh({
  tables,
  enabled    = true,
  debounceMs = 500,
}: UseRealtimeRefreshOptions): void {
  const router       = useRouter();
  const timeoutRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelsRef  = useRef<RealtimeChannel[]>([]);

  // Stable string key including any filter, so callers can pass an inline
  // array literal without unmount/remount churn between renders.
  const tablesKey = tables.map((t) => {
    const n = normalize(t);
    return n.filter ? `${n.table}?${n.filter}` : n.table;
  }).join(",");

  useEffect(() => {
    if (!enabled || tables.length === 0) return;

    const supabase = createClient();
    const channels: RealtimeChannel[] = [];

    // Channel names need to be unique per mount. React StrictMode (and any
    // future fast-refresh) mounts the effect twice in dev; if both mounts
    // used the same channel name, the cleanup's removeChannel from the
    // first mount would race with the second mount's supabase.channel(name)
    // call. Supabase returns the still-subscribed instance from its cache,
    // then .on(...) throws "cannot add postgres_changes callbacks ... after
    // subscribe()". A short random suffix sidesteps the cache lookup.
    const mountId = Math.random().toString(36).slice(2, 10);

    const scheduleRefresh = () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => {
        router.refresh();
        timeoutRef.current = null;
      }, debounceMs);
    };

    for (const t of tables) {
      const { table, filter } = normalize(t);
      const channelName = `mic:${table}:${mountId}`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const subscription: any = { event: "*", schema: "public", table };
      if (filter) subscription.filter = filter;

      const channel = supabase
        .channel(channelName)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .on("postgres_changes" as any, subscription, scheduleRefresh)
        .subscribe();
      channels.push(channel);
    }
    channelsRef.current = channels;

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      for (const channel of channels) {
        void supabase.removeChannel(channel);
      }
      channelsRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, debounceMs, router, tablesKey]);
}

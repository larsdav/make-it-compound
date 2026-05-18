"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

/**
 * Track Plaid transaction-sync status for the signed-in user.
 *
 * Behaviour:
 *   • Initial state: queries `transactions_sync_queue` for any row in
 *     `pending` or `processing` state belonging to this user. Sets
 *     `state = "syncing"` if one exists.
 *   • Subscribes via Realtime — flips to "syncing" on a new pending/processing
 *     row, "synced" briefly on completion, "idle" after a short delay.
 *   • The "synced" pulse lasts SUCCESS_FADE_MS so the user sees acknowledgement.
 *   • `lastSyncedAt` is set when a row transitions to `completed`.
 *
 * RLS makes this safe — only rows where `user_id = auth.uid()` are visible
 * to the client. Coaches don't see customers' sync activity here (that's a
 * deliberate scope choice; coach-facing sync surfacing is future work).
 */

const SUCCESS_FADE_MS = 4_000;

export type SyncState = "idle" | "syncing" | "synced" | "failed";

export interface PlaidSyncStatus {
  state:         SyncState;
  /** ISO timestamp of the most recent successful sync this session saw. */
  lastSyncedAt:  string | null;
}

export function usePlaidSyncStatus(userId: string | null): PlaidSyncStatus {
  const [state, setState]                = useState<SyncState>("idle");
  const [lastSyncedAt, setLastSyncedAt]  = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let fadeTimeout: ReturnType<typeof setTimeout> | null = null;

    const clearFade = () => {
      if (fadeTimeout) {
        clearTimeout(fadeTimeout);
        fadeTimeout = null;
      }
    };

    // 1. Initial probe — if there's already an in-flight job, show syncing.
    (async () => {
      const { data } = await supabase
        .from("transactions_sync_queue")
        .select("id, status")
        .eq("user_id", userId)
        .in("status", ["pending", "processing"])
        .limit(1)
        .maybeSingle();
      if (data) setState("syncing");
    })();

    // 2. Realtime — any status change for our rows.
    const channel = supabase
      .channel(`sync-status:${userId}`)
      .on(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        "postgres_changes" as any,
        {
          event:  "*",
          schema: "public",
          table:  "transactions_sync_queue",
          filter: `user_id=eq.${userId}`,
        },
        (payload: { new?: { status?: string; completed_at?: string | null } }) => {
          const status = payload.new?.status;
          if (status === "pending" || status === "processing") {
            clearFade();
            setState("syncing");
          } else if (status === "completed") {
            clearFade();
            setState("synced");
            setLastSyncedAt(payload.new?.completed_at ?? new Date().toISOString());
            fadeTimeout = setTimeout(() => setState("idle"), SUCCESS_FADE_MS);
          } else if (status === "failed" || status === "dead_letter") {
            clearFade();
            setState("failed");
          }
        },
      )
      .subscribe();

    return () => {
      clearFade();
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  return { state, lastSyncedAt };
}

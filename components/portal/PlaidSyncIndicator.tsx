"use client";

import { usePlaidSyncStatus, type SyncState } from "@/lib/hooks/usePlaidSyncStatus";

interface Props {
  /** Authenticated user id — pass null when no session to disable the hook. */
  userId: string | null;
  className?: string;
}

/**
 * Tiny status pill that sits in the portal header.
 *
 *   idle    → renders nothing (no chrome when there's nothing to say)
 *   syncing → green pulse with "Syncing your transactions…"
 *   synced  → "Synced just now" briefly (4s) then back to idle
 *   failed  → rose pill with a manual-retry hint
 *
 * Driven by usePlaidSyncStatus which uses Realtime on transactions_sync_queue.
 */
export default function PlaidSyncIndicator({ userId, className }: Props) {
  const { state } = usePlaidSyncStatus(userId);

  if (state === "idle") return null;

  const props = describe(state);
  return (
    <div
      role="status"
      aria-live="polite"
      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium ${props.color} ${className ?? ""}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${props.dot}`} aria-hidden="true" />
      {props.label}
    </div>
  );
}

function describe(state: SyncState): { label: string; color: string; dot: string } {
  switch (state) {
    case "syncing":
      return {
        label: "Syncing your transactions…",
        color: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
        dot:   "bg-emerald-500 animate-pulse",
      };
    case "synced":
      return {
        label: "Synced just now",
        color: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
        dot:   "bg-emerald-500",
      };
    case "failed":
      return {
        label: "Sync failed — retry from Accounts",
        color: "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
        dot:   "bg-rose-500",
      };
    default:
      return { label: "", color: "", dot: "" };
  }
}

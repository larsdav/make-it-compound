/**
 * React Query client + the keys catalog.
 *
 * Centralising query keys here keeps invalidation correct: any mutation
 * that touches accounts MUST invalidate `qk.accounts.all`, etc. The
 * realtime WebSocket invalidator (src/realtime.ts) also reads from this
 * catalog so a server-side change can target the right cache slice.
 */

import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Mobile is friendlier with a slightly longer stale-time than the
      // web — keeps the dashboard from re-fetching when the user
      // briefly backgrounds the app.
      staleTime:       60_000,
      gcTime:          5 * 60_000,
      refetchOnWindowFocus: false,
      retry:           1,
    },
    mutations: {
      retry: 0,
    },
  },
});

export const qk = {
  boot:    ["boot"] as const,
  version: (platform: string, version?: string) => ["version", platform, version ?? ""] as const,
  accounts: {
    all:    ["accounts"] as const,
    detail: (id: string) => ["accounts", id] as const,
  },
  transactions: {
    list:   (filters: Record<string, string | undefined>) => ["transactions", filters] as const,
    detail: (id: string) => ["transactions", id] as const,
  },
  categories: ["categories"] as const,
  budgets:    (month: string) => ["budgets", month] as const,
  goals:      ["goals"] as const,
  goal:       (id: string) => ["goals", id] as const,
  debts:      ["debts"] as const,
  recurring:  ["recurring"] as const,
  notifications: ["notifications"] as const,
  household:  ["household"] as const,
  profile:    ["profile"] as const,
  notificationPrefs: ["notification-prefs"] as const,
  insights:   ["insights"] as const,
  netWorth:   ["net-worth"] as const,
} as const;

/**
 * React Query client + the keys catalog.
 *
 * Centralising query keys here keeps invalidation correct: any mutation
 * that touches accounts MUST invalidate `qk.accounts.all`, etc. The
 * realtime WebSocket invalidator (src/realtime.ts) also reads from this
 * catalog so a server-side change can target the right cache slice.
 *
 * Cache persistence: the cache is mirrored to AsyncStorage via
 * `@tanstack/react-query-persist-client`, so a cold launch renders the
 * last-seen data immediately while a background refetch runs. Without
 * this, every cold launch flashes a skeleton screen on the dashboard.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient } from "@tanstack/react-query";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Mobile is friendlier with a slightly longer stale-time than the
      // web — keeps the dashboard from re-fetching when the user
      // briefly backgrounds the app.
      staleTime:       60_000,
      gcTime:          24 * 60 * 60_000, // 24h — cache survives across launches
      refetchOnWindowFocus: false,
      // offlineFirst: serve from cache when offline, queue mutations for
      // when connection returns. Default 'online' rejects all queries +
      // mutations when offline — wrong UX for a mobile app.
      networkMode:     "offlineFirst",
      retry: (failureCount, error) => {
        // Don't retry 4xx auth/validation errors — they won't fix themselves.
        const status = (error as { status?: number } | null)?.status;
        if (typeof status === "number" && status >= 400 && status < 500) return false;
        return failureCount < 1;
      },
    },
    mutations: {
      networkMode: "offlineFirst",
      retry: 0,
    },
  },
});

export const persister = createAsyncStoragePersister({
  storage:       AsyncStorage,
  // Storage key — bump the version segment to invalidate cached data
  // across a deploy that changes the cache shape. Bumped v1→v2 (2026-06-02):
  // a persisted infinite-query (transactions) could rehydrate with
  // `data.pages` undefined, crashing react-query's getNextPageParam
  // ("Cannot read property 'length' of undefined") on the Activity tab.
  key:           "compound:rq-cache:v2",
  // Throttle writes so a flurry of invalidations doesn't hammer AsyncStorage.
  throttleTime:  1000,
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
  wealthBuilding: ["wealth-building"] as const,
  netWorthMilestone: ["net-worth-milestone"] as const,
  coachMessages: ["coach-messages"] as const,
} as const;

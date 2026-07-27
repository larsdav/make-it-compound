import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import type { MobileBootResponse } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { useAuthStore } from "../stores/auth";

/**
 * The server-side identity snapshot (GET /api/mobile/boot): profile,
 * subscription gate, unread count. Also mirrors the result into the auth
 * store so non-React code (and the coach gate) can read it.
 */
export function useCurrentUser() {
  const session = useAuthStore((s) => s.session);
  const setBoot = useAuthStore((s) => s.setBoot);

  const query = useQuery<MobileBootResponse>({
    queryKey: queryKeys.boot,
    queryFn: api.mobile.boot,
    enabled: session !== null,
    staleTime: 60 * 1000,
  });

  useEffect(() => {
    if (query.data) setBoot(query.data);
  }, [query.data, setBoot]);

  return {
    user: query.data?.user ?? null,
    profile: query.data?.profile ?? null,
    subscription: query.data?.subscription ?? null,
    coachSubscription: query.data?.coachSubscription ?? null,
    sponsorship: query.data?.sponsorship ?? null,
    householdCovered: query.data?.householdCovered ?? false,
    gate: query.data?.gate ?? null,
    gateReason: query.data?.gateReason ?? null,
    planTier: query.data?.planTier ?? "base",
    staleLegalDocs: query.data?.staleLegalDocs ?? [],
    unreadCount: query.data?.unreadCount ?? 0,
    isLoading: query.isLoading,
    // True only when the snapshot has NEVER loaded and the last attempt failed
    // (e.g. offline at cold start). Once `data` is cached, a background-refetch
    // failure must not wall the user — react-query still returns the cache.
    isBootError: query.isError && query.data === undefined,
    error: query.error,
    refetch: query.refetch,
  };
}

import { QueryClient, onlineManager } from "@tanstack/react-query";
import NetInfo from "@react-native-community/netinfo";
import { ApiError } from "./api";

// React Query's default onlineManager listens to browser events that never
// fire on React Native — without this it believes the app is permanently
// online. Wiring it to NetInfo makes paused retries resume the moment the
// connection comes back. Unknown (null) counts as online so a slow NetInfo
// probe at cold start never blocks the first fetches (same convention as
// hooks/useNetwork.ts).
onlineManager.setEventListener((setOnline) =>
  NetInfo.addEventListener((state) => {
    setOnline(state.isConnected !== false);
  }),
);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      // 24h so it covers the persisted cache's maxAge (lib/queryPersist.ts) —
      // a shorter gcTime would GC restored queries the instant they hydrate,
      // defeating cross-launch persistence.
      gcTime: 24 * 60 * 60 * 1000,
      retry: (failureCount, error) => {
        // 4xx are deterministic (auth, validation, not-found) — retrying
        // can't help and 429s would make things worse.
        if (error instanceof ApiError && error.status < 500) return false;
        // Connection failures (fetch throws TypeError) deserve an extra
        // attempt — mobile radios drop and recover within seconds.
        if (error instanceof TypeError) return failureCount < 3;
        return failureCount < 2;
      },
      // Offline-first: attempt the fetch even while NetInfo reports offline
      // (it fails fast), keep serving cached data, and pause retries until
      // the connection returns — screens render their last-known state
      // instead of an error while the radio is gone.
      networkMode: "offlineFirst",
    },
    mutations: {
      // "always", NOT "online": with onlineManager wired, "online" would
      // PAUSE a write made offline and replay it silently on reconnect —
      // breaking the optimistic-update contract (onError rollback + toast).
      // A categorize tapped on the subway should fail visibly right away.
      networkMode: "always",
    },
  },
});

/**
 * TanStack Query key factory. Keys mirror the REST resources in lib/api.ts —
 * always build keys through this object so invalidation prefixes line up.
 */

export const queryKeys = {
  boot: ["boot"] as const,
  dashboard: ["dashboard"] as const,
  profile: ["profile"] as const,
  accounts: ["accounts"] as const,
  categories: ["categories"] as const,
  budget: {
    all: ["budget"] as const,
    month: (month: string) => ["budget", month] as const,
  },
  transactions: {
    all: ["transactions"] as const,
    list: (filters: Record<string, string | number | undefined>) =>
      ["transactions", "list", filters] as const,
    detail: (id: string) => ["transactions", "detail", id] as const,
  },
  goals: {
    all: ["goals"] as const,
    detail: (id: string) => ["goals", id] as const,
  },
  debts: {
    all: ["debts"] as const,
    detail: (id: string) => ["debts", id] as const,
  },
  recurring: ["recurring"] as const,
  wealthBuilding: ["wealth-building"] as const,
  reports: {
    all: ["reports"] as const,
    month: (month: string) => ["reports", month] as const,
  },
  notifications: {
    list: ["notifications"] as const,
    preferences: ["notifications", "preferences"] as const,
  },
  household: ["household"] as const,
  coach: {
    mine: ["coach", "mine"] as const,
    directory: (specialty?: string) => ["coach", "directory", specialty ?? "all"] as const,
    messages: ["coach", "messages"] as const,
    clientMessages: (clientId: string) => ["coach", "clients", clientId, "messages"] as const,
  },
} as const;

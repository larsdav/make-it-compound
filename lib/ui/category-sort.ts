"use client";

import { useSyncExternalStore } from "react";

/**
 * Recent-picks store for dropdown pickers, generalized across picker kinds:
 * every picker in the app (categories, envelopes, zero-based categories,
 * custom buckets) lists its options A-Z with a "Recent" group of the user's
 * last few picks on top. Each kind has its own localStorage key + MRU list,
 * shared across every mounted dropdown of that kind (and across tabs).
 */
export type RecentPickKind =
  | "categories"
  | "envelopes"
  | "zero-based-categories"
  | "custom-buckets";

const MAX_RECENT = 3;

// "categories" predates the generalization — its key is grandfathered so
// existing users keep their recents.
function storageKey(kind: RecentPickKind): string {
  return `mic:recent-${kind}`;
}

interface MinimalItem {
  id: string;
  name: string;
}

interface KindStore {
  listeners: Set<() => void>;
  cachedSnapshot: string[];
  cachedSnapshotJSON: string;
}

const stores = new Map<RecentPickKind, KindStore>();

function storeFor(kind: RecentPickKind): KindStore {
  let s = stores.get(kind);
  if (!s) {
    s = { listeners: new Set(), cachedSnapshot: [], cachedSnapshotJSON: "[]" };
    stores.set(kind, s);
  }
  return s;
}

function notify(kind: RecentPickKind) {
  for (const fn of storeFor(kind).listeners) fn();
}

function readFromStorage(kind: RecentPickKind): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(kind));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function refreshSnapshot(kind: RecentPickKind) {
  const s = storeFor(kind);
  const next = readFromStorage(kind);
  const nextJSON = JSON.stringify(next);
  if (nextJSON !== s.cachedSnapshotJSON) {
    s.cachedSnapshot = next;
    s.cachedSnapshotJSON = nextJSON;
  }
}

function writeToStorage(kind: RecentPickKind, ids: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(kind), JSON.stringify(ids.slice(0, MAX_RECENT)));
  } catch {
    // localStorage full or blocked — silently drop
  }
}

function subscribe(kind: RecentPickKind, callback: () => void): () => void {
  const s = storeFor(kind);
  s.listeners.add(callback);
  // Cross-tab updates
  const onStorage = (e: StorageEvent) => {
    if (e.key === storageKey(kind)) {
      refreshSnapshot(kind);
      notify(kind);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    s.listeners.delete(callback);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function getSnapshot(kind: RecentPickKind): string[] {
  const s = storeFor(kind);
  // First read on the client establishes the initial snapshot.
  if (s.cachedSnapshotJSON === "[]" && typeof window !== "undefined") {
    refreshSnapshot(kind);
  }
  return s.cachedSnapshot;
}

function getServerSnapshot(kind: RecentPickKind): string[] {
  return storeFor(kind).cachedSnapshot;
}

export function recordRecentPick(kind: RecentPickKind, id: string) {
  if (!id) return;
  const current = readFromStorage(kind).filter((x) => x !== id);
  const next = [id, ...current].slice(0, MAX_RECENT);
  writeToStorage(kind, next);
  refreshSnapshot(kind);
  notify(kind);
}

export function recordRecentCategory(id: string) {
  recordRecentPick("categories", id);
}

/** Sort picker items alphabetically (case-insensitive) by name. Pure. */
export function sortCategoriesAlpha<T extends MinimalItem>(cats: T[]): T[] {
  return [...cats].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** Split into a recent group (in MRU order) and the rest (A-Z). */
export function partitionByRecent<T extends MinimalItem>(
  cats: T[],
  recentIds: string[],
): { recent: T[]; rest: T[] } {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const recent: T[] = [];
  for (const id of recentIds) {
    const c = byId.get(id);
    if (c) recent.push(c);
  }
  const recentSet = new Set(recent.map((c) => c.id));
  const rest = sortCategoriesAlpha(cats.filter((c) => !recentSet.has(c.id)));
  return { recent, rest };
}

/**
 * Hook returning the user's most-recently-picked ids for one picker kind.
 * Persists in localStorage and notifies every mounted consumer when a pick
 * is recorded (so two open dropdowns stay in sync without a refresh).
 */
export function useRecentPicks(kind: RecentPickKind): {
  recentIds: string[];
  record: (id: string) => void;
} {
  const recentIds = useSyncExternalStore(
    (cb) => subscribe(kind, cb),
    () => getSnapshot(kind),
    () => getServerSnapshot(kind),
  );
  return { recentIds, record: (id: string) => recordRecentPick(kind, id) };
}

export function useRecentCategories(): {
  recentIds: string[];
  record: (id: string) => void;
} {
  return useRecentPicks("categories");
}

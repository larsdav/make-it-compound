"use client";

import { useSyncExternalStore } from "react";

const STORAGE_KEY = "mic:recent-categories";
const MAX_RECENT = 3;

interface MinimalCategory {
  id: string;
  name: string;
}

const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

let cachedSnapshot: string[] = [];
let cachedSnapshotJSON = "[]";

function readFromStorage(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function refreshSnapshot() {
  const next = readFromStorage();
  const nextJSON = JSON.stringify(next);
  if (nextJSON !== cachedSnapshotJSON) {
    cachedSnapshot = next;
    cachedSnapshotJSON = nextJSON;
  }
}

function writeToStorage(ids: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids.slice(0, MAX_RECENT)));
  } catch {
    // localStorage full or blocked — silently drop
  }
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  // Cross-tab updates
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      refreshSnapshot();
      notify();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(callback);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function getSnapshot(): string[] {
  // First read on the client establishes the initial snapshot.
  if (cachedSnapshotJSON === "[]" && typeof window !== "undefined") {
    refreshSnapshot();
  }
  return cachedSnapshot;
}

function getServerSnapshot(): string[] {
  return cachedSnapshot;
}

export function recordRecentCategory(id: string) {
  if (!id) return;
  const current = readFromStorage().filter((x) => x !== id);
  const next = [id, ...current].slice(0, MAX_RECENT);
  writeToStorage(next);
  refreshSnapshot();
  notify();
}

/** Sort categories alphabetically (case-insensitive) by name. Pure. */
export function sortCategoriesAlpha<T extends MinimalCategory>(cats: T[]): T[] {
  return [...cats].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** Split into a recent group (in MRU order) and the rest (A-Z). */
export function partitionByRecent<T extends MinimalCategory>(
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
 * Hook returning the user's most-recently-picked category ids. Persists
 * in localStorage and notifies every mounted consumer when a pick is
 * recorded (so two open dropdowns stay in sync without a refresh).
 */
export function useRecentCategories(): {
  recentIds: string[];
  record: (id: string) => void;
} {
  const recentIds = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { recentIds, record: recordRecentCategory };
}

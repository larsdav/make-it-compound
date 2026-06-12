"use client";

import { useEffect } from "react";

/**
 * Targets edited inline on /app/budget need to refresh the method dashboards
 * rendered above the editor — those are self-fetching client components
 * (router.refresh() can't reach their state), so the editors broadcast a
 * window event and each dashboard refetches on it.
 */
const TARGETS_SAVED_EVENT = "compound:budget-targets-saved";

export function notifyTargetsSaved(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(TARGETS_SAVED_EVENT));
  }
}

export function useTargetsSavedListener(onSaved: () => void): void {
  useEffect(() => {
    window.addEventListener(TARGETS_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(TARGETS_SAVED_EVENT, onSaved);
  }, [onSaved]);
}

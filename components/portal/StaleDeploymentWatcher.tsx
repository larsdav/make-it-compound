"use client";

/**
 * Last-resort net for deploy skew (mechanism: lib/errors/stale-deployment.ts).
 *
 * Three ways a dead Server Action id can surface, and what covers each:
 *   1. the call site `catch`es  → `toastActionError` (the common case)
 *   2. it escapes to a boundary → `StaleDeploymentFallback` in the route's
 *                                 error.tsx
 *   3. nothing handles it       → an unhandled rejection, which is THIS
 *                                 component: without it the click is a silent
 *                                 no-op and the feature looks dead
 *
 * (3) is the shape of a floating/void'd action call. Mounted once per portal
 * layout; the toast is id-deduped so overlapping surfaces show one prompt.
 * Listener only — it never swallows the rejection, so Sentry still sees it.
 */

import { useEffect } from "react";
import { isStaleDeploymentError, toastStaleDeployment } from "@/lib/errors/stale-deployment";

export default function StaleDeploymentWatcher() {
  useEffect(() => {
    function onRejection(e: PromiseRejectionEvent) {
      if (isStaleDeploymentError(e.reason)) toastStaleDeployment();
    }
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, []);

  return null;
}

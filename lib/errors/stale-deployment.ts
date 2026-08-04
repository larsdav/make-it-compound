"use client";

/**
 * Deployment-skew handling for Server Action calls.
 *
 * A browser tab that was loaded BEFORE a deploy still holds the previous
 * build's client bundle, and that bundle references Server Action ids from
 * that build. After the worker is replaced, POSTing one of those ids hits
 * a server that has never heard of it: Next answers 404 with the
 * `x-nextjs-action-not-found` header, logs
 * `Failed to find Server Action "<id>". This request might be from an older
 * or newer deployment.`, and the client router rejects the action promise
 * with an `UnrecognizedActionError`.
 *
 * This is NOT a transient failure — retrying the same click posts the same
 * dead id forever. Only reloading the page (which pulls the new bundle) can
 * fix it, so a plain "Please try again" toast is actively wrong advice and
 * reads like a broken feature. (Seen in prod 2026-08-03: the /app/subscriptions
 * attention-card dismissals failed for a tab opened before the 13:20 UTC
 * deploy; the only server-side trace was the Next warning above.)
 *
 * Three layers cover it, because a rejected action can end up in three
 * different places depending on how the call site is written:
 *   1. the call site `catch`es → `toastActionError(err, fallbackCopy)` here
 *      (skew gets the reload prompt, everything else keeps the surface's own
 *      copy). Use `setX(toastActionError(...))` where inline error text is
 *      also rendered, so the two can't contradict each other.
 *   2. it escapes to an error boundary (the shape of an un-`catch`ed call in
 *      an async transition) → each portal `error.tsx` short-circuits to
 *      `components/errors/StaleDeploymentFallback` — its "Try Again" calls
 *      `reset()`, which re-runs the same dead id.
 *   3. nothing handles it at all → `components/portal/StaleDeploymentWatcher`
 *      listens for the unhandled rejection.
 *
 * Web-only by construction — the mobile app calls `/api/*` (plain REST, no
 * action ids), so there is no mobile mirror for this.
 */

import { unstable_isUnrecognizedActionError } from "next/navigation";
import { toast } from "sonner";
import { GENERIC_ERRORS } from "./messages";

/**
 * True when a rejected Server Action call failed because the running tab is
 * from a different deployment than the server.
 *
 * Checks the error NAME first: Next's predicate is an `instanceof` test, so
 * it misses an error that crossed a boundary and lost its prototype chain.
 * Next's own predicate then backstops the reverse case (a future version that
 * stops setting `name`), called defensively — this runs INSIDE a `catch`, so
 * an `unstable_` export that disappears upstream must degrade to "not skew",
 * never throw a second error over the first.
 */
export function isStaleDeploymentError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  if ((err as { name?: unknown }).name === "UnrecognizedActionError") return true;
  return (
    typeof unstable_isUnrecognizedActionError === "function" &&
    unstable_isUnrecognizedActionError(err)
  );
}

/**
 * Single toast id so a page that fires several actions (or a user who clicks
 * twice) gets one reload prompt, not a stack of identical ones.
 */
const STALE_TOAST_ID = "stale-deployment";

/**
 * Show the reload prompt for a stale-deployment failure. Never auto-dismisses
 * (the tab stays broken until reloaded) and never reloads on its own — other
 * surfaces may have unsaved input, so the reload is the user's call.
 */
export function toastStaleDeployment(): void {
  toast.error(GENERIC_ERRORS.staleDeployment, {
    id: STALE_TOAST_ID,
    duration: Infinity,
    action: {
      label: "Reload",
      onClick: () => window.location.reload(),
    },
  });
}

/**
 * Toast the right thing for a failed Server Action call.
 *
 * @param err      the caught rejection
 * @param fallback the surface's own copy for a genuine server/network failure
 * @returns the copy that was actually shown — so a surface that ALSO renders
 *          an inline error can stay in sync with the toast instead of
 *          contradicting it (`setServerError(toastActionError(e, msg))`).
 *          Use `isStaleDeploymentError` directly when you need the boolean.
 */
export function toastActionError(err: unknown, fallback: string): string {
  if (isStaleDeploymentError(err)) {
    toastStaleDeployment();
    return GENERIC_ERRORS.staleDeployment;
  }
  toast.error(fallback);
  return fallback;
}

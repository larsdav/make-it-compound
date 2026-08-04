"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { revokeOrphan, dismissOrphan } from "./actions";
import { logClientError } from "@/lib/log-client";

/**
 * Revoke / Dismiss controls for one orphaned-Plaid-item row.
 *
 * `revokeOrphan`/`dismissOrphan` are plain `FormData => Promise<void>` Server
 * Actions that throw on failure (unauthorized, missing MFA step-up, missing
 * userId) rather than returning a result — so a failure previously vanished
 * silently and the button never disabled while the request was in flight.
 * This wraps each in `useActionState` via a local adapter that catches the
 * throw and surfaces it, adds a pending-disable, and gates the destructive
 * "Revoke" behind an inline two-step confirm (mirrors HouseholdMembersPanel's
 * confirmLeave pattern). Dismiss is non-destructive (can re-flag later) so it
 * only gets the pending-disable + error surfacing.
 */

type ActionState = { ok: true } | { ok: false; error: string } | null;

// revokeOrphan/dismissOrphan redirect() to /auth/mfa when the admin hasn't
// stepped up recently — Next's redirect() works by throwing a special error
// tagged with a "NEXT_REDIRECT;..." digest that the framework catches higher
// up the tree. A bare catch here would swallow that and misreport it as a
// failure instead of letting the redirect happen — detect + rethrow it.
function rethrowIfRedirect(e: unknown): void {
  if (typeof e === "object" && e !== null && "digest" in e && typeof (e as { digest?: unknown }).digest === "string" && (e as { digest: string }).digest.startsWith("NEXT_REDIRECT")) {
    throw e;
  }
}

async function runRevoke(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await revokeOrphan(formData);
    return { ok: true };
  } catch (e) {
    rethrowIfRedirect(e);
    // Raw throw text (DB/Plaid internals) never goes on screen — even here.
    logClientError("admin.orphan_revoke_failed", e, { module: "admin.orphaned-items" });
    return { ok: false, error: "Couldn't revoke that item. Check the worker logs and try again." };
  }
}

async function runDismiss(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await dismissOrphan(formData);
    return { ok: true };
  } catch (e) {
    rethrowIfRedirect(e);
    logClientError("admin.orphan_dismiss_failed", e, { module: "admin.orphaned-items" });
    return { ok: false, error: "Couldn't dismiss that item. Check the worker logs and try again." };
  }
}

export default function OrphanRowActions({ userId }: { userId: string }) {
  const [revokeState, revokeAction] = useActionState<ActionState, FormData>(runRevoke, null);
  const [dismissState, dismissAction] = useActionState<ActionState, FormData>(runDismiss, null);
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center">
        {confirmingRevoke ? (
          <form action={revokeAction} className="inline-flex items-center gap-2">
            <input type="hidden" name="userId" value={userId} />
            <span className="text-xs text-gray-500 dark:text-ink-50/65">Revoke?</span>
            <RevokeConfirmButton />
            <button
              type="button"
              onClick={() => setConfirmingRevoke(false)}
              className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50"
            >
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmingRevoke(true)}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 mr-2"
          >
            Revoke
          </button>
        )}

        <form action={dismissAction} className="inline">
          <input type="hidden" name="userId" value={userId} />
          <DismissButton />
        </form>
      </div>
      {revokeState && !revokeState.ok && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{revokeState.error}</p>
      )}
      {dismissState && !dismissState.ok && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{dismissState.error}</p>
      )}
    </div>
  );
}

function RevokeConfirmButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
    >
      {pending ? "Revoking…" : "Yes, revoke"}
    </button>
  );
}

function DismissButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="text-xs px-3 py-1.5 rounded-lg bg-stone-200 dark:bg-ink-750 text-gray-700 dark:text-ink-50/80 hover:bg-stone-300 disabled:opacity-50"
    >
      {pending ? "Dismissing…" : "Dismiss"}
    </button>
  );
}

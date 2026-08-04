"use client";

import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { adminApproveCoach, adminRejectCoach, type AdminActionResult } from "./actions";
import Button from "@/components/ui/Button";
import { logClientError } from "@/lib/log-client";

/**
 * Approve / Reject controls for a pending coach application.
 *
 * Wraps the `adminApproveCoach`/`adminRejectCoach` Server Actions (which
 * return `{ok, error}`) in `useActionState` so a failure renders inline
 * instead of being silently discarded, and the submit button disables while
 * pending so a double-click can't send two approval/rejection emails. On
 * success we `router.refresh()` — these Server Actions don't call
 * `revalidatePath` themselves (that lived in the page's now-removed inline
 * action wrappers), so the pending queue needs an explicit refresh to drop
 * the row.
 */

type ActionState = AdminActionResult | null;

async function approveAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const coachId = String(formData.get("coachId") ?? "");
  if (!coachId) return { ok: false, error: "Missing coach id" };
  // useActionState surfaces a thrown action to the error boundary, blanking the
  // whole applications table; return the failure as state so only this row shows it.
  try {
    return await adminApproveCoach(coachId);
  } catch (e) {
    logClientError("admin.coach_approve_failed", e, { module: "admin.coach-applications" });
    return { ok: false, error: "Couldn't approve this coach. Check your connection and try again — nothing was changed." };
  }
}

async function rejectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const coachId = String(formData.get("coachId") ?? "");
  const reason  = String(formData.get("reason") ?? "").trim();
  if (!coachId || !reason) return { ok: false, error: "A reason is required." };
  try {
    return await adminRejectCoach(coachId, reason);
  } catch (e) {
    logClientError("admin.coach_reject_failed", e, { module: "admin.coach-applications" });
    return { ok: false, error: "Couldn't reject this application. Check your connection and try again — nothing was changed." };
  }
}

export function ApproveButton({ coachId }: { coachId: string }) {
  const router = useRouter();
  const [state, action] = useActionState<ActionState, FormData>(approveAction, null);
  const seen = useRef<ActionState>(null);
  useEffect(() => {
    if (state && state !== seen.current) {
      seen.current = state;
      if (state.ok) router.refresh();
    }
  }, [state, router]);
  return (
    <form action={action}>
      <input type="hidden" name="coachId" value={coachId} />
      <SubmitButton />
      {state && !state.ok && (
        <p role="alert" className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">{state.error}</p>
      )}
    </form>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" size="sm" fullWidth loading={pending} disabled={pending}>
      {pending ? "Approving…" : "Approve"}
    </Button>
  );
}

export function RejectForm({ coachId }: { coachId: string }) {
  const router = useRouter();
  const [state, action] = useActionState<ActionState, FormData>(rejectAction, null);
  const seen = useRef<ActionState>(null);
  useEffect(() => {
    if (state && state !== seen.current) {
      seen.current = state;
      if (state.ok) router.refresh();
    }
  }, [state, router]);
  return (
    <details className="group">
      <summary className="cursor-pointer w-full px-4 py-2 rounded-xl border border-rose-200 dark:border-rose-900/40 text-rose-700 dark:text-rose-400 text-sm font-bold text-center hover:bg-rose-50 dark:hover:bg-rose-950/30 list-none select-none">
        Reject
      </summary>
      <form action={action} className="mt-2 space-y-2">
        <input type="hidden" name="coachId" value={coachId} />
        <textarea
          name="reason"
          required
          rows={2}
          placeholder="Reason for rejection (required, sent to applicant)"
          className="w-full px-3 py-2 rounded-xl border border-stone-200 bg-white text-sm text-brand-black focus:outline-none focus:ring-2 focus:ring-rose-300 resize-none"
        />
        <RejectSubmitButton />
        {state && !state.ok && (
          <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{state.error}</p>
        )}
      </form>
    </details>
  );
}

function RejectSubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive" size="sm" fullWidth loading={pending} disabled={pending}>
      {pending ? "Rejecting…" : "Confirm Rejection"}
    </Button>
  );
}

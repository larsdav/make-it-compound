"use client";

/**
 * Coach in-app cancellation flow.
 *
 *   Step 1 — impact warning: shows the active-client count; the coach must
 *            check an acknowledgement box before continuing (re-enforced
 *            server-side via `acknowledgeClients`).
 *   Step 2 — reason capture (same taxonomy as the consumer flow; stored in
 *            compound-audit before the provider call).
 *   Step 3 — confirmation. The cancel lands at period end; the webhook then
 *            ends client connections and emails each active client (never
 *            including the reason).
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CANCELLATION_REASONS,
  CANCELLATION_REASON_LABELS,
  type CancellationReason,
} from "@/lib/billing/cancellation";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";

type Step = "impact" | "reason" | "confirm" | "done";

interface Props {
  activeClients:    number;
  endsAtFormatted:  string | null;
}

export default function CancelCoachPlanFlow({ activeClients, endsAtFormatted }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>(activeClients > 0 ? "impact" : "reason");
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState<CancellationReason | null>(null);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [endsAt, setEndsAt] = useState<string | null>(endsAtFormatted);
  const openerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useFocusTrap(open, close);

  useEffect(() => {
    if (open) {
      dialogRef.current?.focus();
    } else {
      openerRef.current?.focus();
    }
  }, [open, step, dialogRef]);

  function close() {
    setOpen(false);
    setStep(activeClients > 0 ? "impact" : "reason");
    setError("");
    if (step === "done") router.refresh();
  }

  async function submitCancel() {
    if (!reason) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/coach/billing/cancel", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason,
          details: details.trim() || undefined,
          acknowledgeClients: activeClients > 0 ? acknowledged : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { endsAt?: string | null; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not cancel your subscription.");
      if (data.endsAt) {
        setEndsAt(new Date(data.endsAt).toLocaleDateString("en-US", {
          month: "long", day: "numeric", year: "numeric",
        }));
      }
      setStep("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not cancel your subscription.");
    } finally {
      setBusy(false);
    }
  }

  const endDateText = endsAt ?? "the end of your billing period";

  return (
    <>
      <button
        ref={openerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="text-sm text-gray-500 dark:text-ink-50/65 underline underline-offset-2 hover:text-rose-700 dark:hover:text-rose-400 min-h-11 px-2"
      >
        Cancel coaching plan
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="coach-cancel-title"
            tabIndex={-1}
            className="w-full max-w-md bg-white dark:bg-ink-800 rounded-2xl border border-stone-200 dark:border-white/8 shadow-xl p-6 space-y-4 outline-none max-h-[90vh] overflow-y-auto"
          >
            {step === "impact" && (
              <>
                <h2 id="coach-cancel-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  This affects your clients
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  You have <strong>{activeClients} active client{activeClients === 1 ? "" : "s"}</strong>.
                  Cancelling will end their access to your coaching dashboard, and your access to
                  their data. They keep their own Compound accounts if they have one — their
                  personal budgeting data is unaffected.
                </p>
                <label className="flex items-start gap-3 p-3 rounded-lg border border-stone-200 dark:border-white/5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-brand-green"
                  />
                  <span className="text-sm text-brand-black dark:text-ink-50">
                    I understand my clients will lose access to coaching when my plan ends.
                  </span>
                </label>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750">
                    Never Mind
                  </button>
                  <button
                    type="button"
                    disabled={!acknowledged}
                    onClick={() => setStep("reason")}
                    className="px-4 py-2 min-h-11 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85 disabled:opacity-50"
                  >
                    Continue
                  </button>
                </div>
              </>
            )}

            {step === "reason" && (
              <>
                <h2 id="coach-cancel-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Why are you leaving?
                </h2>
                <fieldset className="space-y-1">
                  <legend className="sr-only">Cancellation Reason</legend>
                  {CANCELLATION_REASONS.map((r) => (
                    <label key={r} className="flex items-center gap-3 py-2 px-2 rounded-lg cursor-pointer hover:bg-stone-50 dark:hover:bg-ink-750 min-h-11">
                      <input
                        type="radio"
                        name="coach-cancel-reason"
                        value={r}
                        checked={reason === r}
                        onChange={() => setReason(r)}
                        className="h-4 w-4 accent-brand-green"
                      />
                      <span className="text-sm text-brand-black dark:text-ink-50">
                        {CANCELLATION_REASON_LABELS[r]}
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div>
                  <label htmlFor="coach-cancel-details" className="block text-xs font-medium text-gray-500 dark:text-ink-50/65 mb-1">
                    Anything else we should know? (optional)
                  </label>
                  <textarea
                    id="coach-cancel-details"
                    value={details}
                    onChange={(e) => setDetails(e.target.value)}
                    maxLength={1000}
                    rows={3}
                    className="w-full rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 px-3 py-2 text-sm text-brand-black dark:text-ink-50"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750">
                    Never Mind
                  </button>
                  <button
                    type="button"
                    disabled={!reason}
                    onClick={() => setStep("confirm")}
                    className="px-4 py-2 min-h-11 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85 disabled:opacity-50"
                  >
                    Continue
                  </button>
                </div>
              </>
            )}

            {step === "confirm" && (
              <>
                <h2 id="coach-cancel-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Confirm Cancellation
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  Your coaching plan ends on <strong>{endDateText}</strong>. You keep full
                  access until then, and you won&apos;t be billed again. Any refund is handled
                  by Paddle under our <a href="/terms" className="underline">Refund Policy</a>.
                  When it ends, your client connections close and
                  each active client is notified by email (your reason is never shared with them).
                </p>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  Your session notes are kept for 90 days after cancellation — resubscribe in
                  that window and you can re-invite your clients and pick up where you left off.
                </p>
                {error && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} disabled={busy} className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 disabled:opacity-50">
                    Keep my plan
                  </button>
                  <button
                    type="button"
                    onClick={submitCancel}
                    disabled={busy}
                    className="px-4 py-2 min-h-11 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 disabled:opacity-50"
                  >
                    {busy ? "Cancelling…" : "Cancel my plan"}
                  </button>
                </div>
              </>
            )}

            {step === "done" && (
              <>
                <h2 id="coach-cancel-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Your plan is set to cancel
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  It ends on <strong>{endDateText}</strong> and won&apos;t renew. Your clients
                  will be notified when it ends.
                </p>
                <div className="flex justify-end">
                  <button type="button" onClick={close} className="px-4 py-2 min-h-11 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85">
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

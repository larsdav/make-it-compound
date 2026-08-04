"use client";

/**
 * In-app cancellation flow (consumer).
 *
 *   Step 1 — reason capture (required before anything is sent to the billing
 *            provider; the API stores it in compound-audit BEFORE the provider call).
 *   Step 1.5 — targeted save offer branched on the reason (growth WS-6):
 *            too_expensive → Plus→Base downgrade and/or monthly→annual switch
 *            (both reuse /api/billing/change-plan — the webhook stays the
 *            single subscriptions writer); not_using_enough → a human-coach
 *            nudge into /app/find-a-coach. Other reasons skip straight to the
 *            pause offer, exactly the pre-WS-6 flow.
 *   Step 2 — pause offer (1–3 months via /api/billing/pause).
 *   Step 3 — confirmation of the end date + what happens to data.
 *
 * Cancelling via the provider's hosted portal is still possible (no reason
 * captured there) — this flow is the primary path surfaced on the billing page.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CANCELLATION_REASONS,
  CANCELLATION_REASON_LABELS,
  type CancellationReason,
} from "@/lib/billing/cancellation";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import Textarea from "@/components/ui/Textarea";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_PCT,
} from "@/app/(main)/_home/pricing-constants";

type Step = "reason" | "offer" | "pause" | "confirm" | "done" | "paused" | "saved";

interface Props {
  /** Pre-formatted end-of-period date for display, if known. */
  endsAtFormatted: string | null;
  /** Current billing cycle + tier — drive the reason-targeted save offers
   *  (WS-6). Optional so older mount sites compile; without them the offer
   *  step simply never shows. */
  currentPlan?: "monthly" | "annual" | "free_trial" | "legacy_free" | null;
  currentTier?: "base" | "plus" | null;
  /** Opener label — defaults to the billing page's quiet link text. */
  openerLabel?: string;
  /** "link" (billing page default) or "button" (the /app/settings/cancel
   *  pre-cancellation screen's single action). */
  openerVariant?: "link" | "button";
}

export default function CancelSubscriptionFlow({
  endsAtFormatted,
  currentPlan = null,
  currentTier = null,
  openerLabel = "Cancel subscription",
  openerVariant = "link",
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("reason");
  const [reason, setReason] = useState<CancellationReason | null>(null);
  const [details, setDetails] = useState("");
  const [pauseMonths, setPauseMonths] = useState<1 | 2 | 3>(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [endsAt, setEndsAt] = useState<string | null>(endsAtFormatted);
  const [resumesAt, setResumesAt] = useState<string | null>(null);
  const [savedKind, setSavedKind] = useState<"base" | "annual" | null>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useFocusTrap(open, close);

  // Reason-targeted save offers (WS-6). "Too expensive" gets the cheaper
  // configurations of the thing they already have; "not using it enough" gets
  // a human. Everything else goes straight to the pause offer.
  const offerDowngrade = reason === "too_expensive" && currentTier === "plus";
  const offerAnnual    = reason === "too_expensive" && currentPlan === "monthly";
  const offerCoach     = reason === "not_using_enough";
  const hasOffer       = offerDowngrade || offerAnnual || offerCoach;

  // Move focus into the dialog on open; restore to the opener on close.
  useEffect(() => {
    if (open) {
      dialogRef.current?.focus();
    } else {
      openerRef.current?.focus();
    }
  }, [open, step, dialogRef]);

  function close() {
    setOpen(false);
    setStep("reason");
    setError("");
    if (step === "done" || step === "paused" || step === "saved") router.refresh();
  }

  /** Accept a save offer — reuses the billing page's change-plan endpoint;
   *  the resulting Paddle webhook does the subscriptions write. */
  async function acceptOffer(kind: "base" | "annual") {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/billing/change-plan", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify(kind === "base" ? { tier: "base" } : { plan: "annual" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setError(data.error ?? "Could not update your plan."); return; }
      setSavedKind(kind);
      setStep("saved");
    } catch {
      // Network/parse failure — `e.message` here is a raw browser string
      // ("Failed to fetch"), never something a user should read.
      setError(GENERIC_ERRORS.unreachable);
    } finally {
      setBusy(false);
    }
  }

  async function submitPause() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/billing/pause", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ months: pauseMonths }),
      });
      const data = (await res.json().catch(() => ({}))) as { resumesAt?: string; error?: string };
      if (!res.ok) { setError(data.error ?? "Could not pause your subscription."); return; }
      setResumesAt(data.resumesAt ?? null);
      setStep("paused");
    } catch {
      setError(GENERIC_ERRORS.unreachable);
    } finally {
      setBusy(false);
    }
  }

  async function submitCancel() {
    if (!reason) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/billing/cancel", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ reason, details: details.trim() || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as { endsAt?: string | null; error?: string };
      if (!res.ok) { setError(data.error ?? "Could not cancel your subscription."); return; }
      if (data.endsAt) {
        setEndsAt(new Date(data.endsAt).toLocaleDateString("en-US", {
          month: "long", day: "numeric", year: "numeric",
        }));
      }
      setStep("done");
    } catch {
      setError(GENERIC_ERRORS.unreachable);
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
        className={
          openerVariant === "button"
            ? "px-5 py-2.5 min-h-11 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700"
            : "text-sm text-gray-500 dark:text-ink-50/65 underline underline-offset-2 hover:text-rose-700 dark:hover:text-rose-400 min-h-11 px-2"
        }
      >
        {openerLabel}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancel-flow-title"
            tabIndex={-1}
            className="w-full max-w-md bg-white dark:bg-ink-800 rounded-2xl border border-stone-200 dark:border-white/8 shadow-xl p-6 space-y-4 outline-none max-h-[90vh] overflow-y-auto"
          >
            {step === "reason" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Why are you leaving?
                </h2>
                <fieldset className="space-y-1">
                  <legend className="sr-only">Cancellation Reason</legend>
                  {CANCELLATION_REASONS.map((r) => (
                    <label key={r} className="flex items-center gap-3 py-2 px-2 rounded-lg cursor-pointer hover:bg-stone-50 dark:hover:bg-ink-750 min-h-11">
                      <input
                        type="radio"
                        name="cancel-reason"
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
                <Textarea
                  id="cancel-details"
                  label="Anything else we should know? (optional)"
                  value={details}
                  onChange={(e) => setDetails(e.target.value)}
                  maxLength={1000}
                  rows={3}
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750">
                    Never Mind
                  </button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!reason}
                    onClick={() => setStep(hasOffer ? "offer" : "pause")}
                  >
                    Continue
                  </Button>
                </div>
              </>
            )}

            {step === "offer" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  {offerCoach ? "Would a real person help?" : "A cheaper way to stay"}
                </h2>

                {offerDowngrade && (
                  <div className="rounded-xl border border-stone-200 dark:border-white/10 p-4 space-y-2">
                    <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
                      Switch to Base — ${PRICE_MONTHLY_USD}/mo
                    </p>
                    <p className="text-xs text-gray-600 dark:text-ink-50/70 leading-relaxed">
                      Keep your budget, bank sync, goals, and history. You&apos;d give up the
                      Plus extras (Ask AI, live holdings, auto home values) — not your setup.
                    </p>
                    <Button type="button" variant="primary" size="sm" onClick={() => acceptOffer("base")} loading={busy}>
                      Switch me to Base
                    </Button>
                  </div>
                )}

                {offerAnnual && (
                  <div className="rounded-xl border border-stone-200 dark:border-white/10 p-4 space-y-2">
                    <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
                      Switch to annual — ${PRICE_ANNUAL_USD}/yr
                    </p>
                    <p className="text-xs text-gray-600 dark:text-ink-50/70 leading-relaxed">
                      Same everything, ~{PRICE_ANNUAL_SAVINGS_PCT}% less than paying monthly.
                    </p>
                    <Button type="button" variant="primary" size="sm" onClick={() => acceptOffer("annual")} loading={busy}>
                      Switch me to annual
                    </Button>
                  </div>
                )}

                {offerCoach && (
                  <div className="rounded-xl border border-stone-200 dark:border-white/10 p-4 space-y-2">
                    <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
                      Talk to a coach — free to browse
                    </p>
                    <p className="text-xs text-gray-600 dark:text-ink-50/70 leading-relaxed">
                      &ldquo;Not using it enough&rdquo; is usually a momentum problem, not an app
                      problem. Vetted coaches on Compound offer intro calls — a real person who
                      can see your numbers and get the budget working for you.
                    </p>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        setOpen(false);
                        router.push("/app/find-a-coach");
                      }}
                    >
                      Browse coaches
                    </Button>
                  </div>
                )}

                {error && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setStep("pause")}
                    disabled={busy}
                    className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 disabled:opacity-50"
                  >
                    No thanks, continue cancelling
                  </button>
                </div>
              </>
            )}

            {step === "saved" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Done — you&apos;re staying
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  {savedKind === "base"
                    ? <>You&apos;re on Base at ${PRICE_MONTHLY_USD}/mo from your next billing date. Everything you&apos;ve set up stays exactly as it is.</>
                    : <>You&apos;re on the annual plan at ${PRICE_ANNUAL_USD}/yr. Everything you&apos;ve set up stays exactly as it is.</>}
                </p>
                <div className="flex justify-end">
                  <Button type="button" variant="primary" size="sm" onClick={close}>
                    Done
                  </Button>
                </div>
              </>
            )}

            {step === "pause" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Before you go — want to pause instead?
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  Pause for up to 3 months and keep your data. You won&apos;t be billed while
                  paused, and everything picks up exactly where you left off.
                </p>
                <Select
                  id="pause-months"
                  label="Pause for"
                  value={pauseMonths}
                  onChange={(e) => setPauseMonths(Number(e.target.value) as 1 | 2 | 3)}
                >
                  <option value={1}>1 month</option>
                  <option value={2}>2 months</option>
                  <option value={3}>3 months</option>
                </Select>
                {error && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
                <div className="flex flex-col sm:flex-row justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setStep("confirm")}
                    disabled={busy}
                    className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 disabled:opacity-50"
                  >
                    No thanks, continue cancelling
                  </button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={submitPause}
                    loading={busy}
                  >
                    {busy ? "Pausing…" : "Pause my subscription"}
                  </Button>
                </div>
              </>
            )}

            {step === "confirm" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Confirm Cancellation
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  Your subscription ends on <strong>{endDateText}</strong>. You keep full
                  access and your data is available until then, and you won&apos;t be billed
                  again. Any refund is handled by Paddle under our{" "}
                  <a href="/terms" className="underline">Refund Policy</a>.
                </p>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  After that date your bank connections are disconnected and your account is
                  locked, but your budget, categories, and history are <strong>kept — not
                  deleted</strong>. Data is only removed if you delete your account.
                </p>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  Changed your mind? Resubscribe anytime at the same price.
                </p>
                {error && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} disabled={busy} className="px-4 py-2 min-h-11 rounded-lg text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 disabled:opacity-50">
                    Keep my subscription
                  </button>
                  <button
                    type="button"
                    onClick={submitCancel}
                    disabled={busy}
                    className="px-4 py-2 min-h-11 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 disabled:opacity-50"
                  >
                    {busy ? "Cancelling…" : "Cancel subscription"}
                  </button>
                </div>
              </>
            )}

            {step === "done" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Your subscription is set to cancel
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  It ends on <strong>{endDateText}</strong> and won&apos;t renew. Your data
                  stays safe — resubscribe anytime to pick up where you left off.
                </p>
                <div className="flex justify-end">
                  <Button type="button" variant="primary" size="sm" onClick={close}>
                    Done
                  </Button>
                </div>
              </>
            )}

            {step === "paused" && (
              <>
                <h2 id="cancel-flow-title" className="text-base font-bold text-brand-black dark:text-ink-50">
                  Your subscription is paused
                </h2>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
                  You won&apos;t be billed while paused
                  {resumesAt
                    ? <> — billing resumes on <strong>{new Date(resumesAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</strong></>
                    : ""}
                  . Your data is kept, and you can resume early any time from this page.
                </p>
                <div className="flex justify-end">
                  <Button type="button" variant="primary" size="sm" onClick={close}>
                    Done
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Resume button shown on the billing page while the subscription is paused. */
export function ResumeSubscriptionButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function resume() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/billing/resume", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setError(data.error ?? "Could not resume your subscription."); setBusy(false); return; }
      router.refresh();
    } catch {
      setError(GENERIC_ERRORS.unreachable);
      setBusy(false);
    }
  }

  return (
    <div>
      <Button
        type="button"
        variant="primary"
        size="sm"
        onClick={resume}
        loading={busy}
      >
        {busy ? "Resuming…" : "Resume subscription"}
      </Button>
      {error && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
    </div>
  );
}

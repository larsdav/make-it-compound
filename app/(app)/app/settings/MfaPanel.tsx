"use client";

import { useState, useTransition, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import RecoveryCodesDisplay from "@/components/auth/RecoveryCodesDisplay";
import { regenerateRecoveryCodesAction } from "./recovery-codes-actions";
import { removeAuthenticatorAction } from "./mfa-actions";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";

interface Props {
  enrolled:           boolean;
  unusedRecoveryCount?: number;
}

export default function MfaPanel({ enrolled, unusedRecoveryCount = 0 }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const regenTrapRef = useFocusTrap(confirmRegen, () => setConfirmRegen(false));

  useEffect(() => {
    if (!confirmReplace) return;
    const firstFocusable = dialogRef.current?.querySelector<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
    firstFocusable?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") { setConfirmReplace(false); triggerRef.current?.focus(); }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button, [href], input, [tabindex]:not([tabindex='-1'])")).filter(el => !el.hasAttribute("disabled"));
      if (focusable.length === 0) return;
      const first = focusable[0]!, last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [confirmReplace]);

  // "Replace" removes the current factor server-side (with a step-up check),
  // then sends the user straight into enrollment for the new device. MFA is
  // mandatory, so we never just remove — we always re-key.
  function handleReplace() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await removeAuthenticatorAction();
        if (!result.ok) {
          // Step-up required → bounce through MFA verify; the user lands back
          // here afterwards and can retry the replacement.
          if (result.stepUpUrl) {
            window.location.href = result.stepUpUrl;
            return;
          }
          setError(result.error);
          setConfirmReplace(false);
          return;
        }
        // Old factor gone — walk straight into enrolling the new authenticator.
        router.push("/auth/mfa/enroll?next=/app/settings/security");
      } catch {
        setError("Couldn't reach the server. Check your connection and try again.");
        setConfirmReplace(false);
      }
    });
  }

  async function handleRegenerate() {
    setError(null);
    setRegenerating(true);
    const result = await regenerateRecoveryCodesAction();
    setRegenerating(false);
    setConfirmRegen(false);
    if (!result.ok) {
      // Step-up required → push user through MFA verify, then they come
      // back here and can retry the action.
      if (result.stepUpUrl) {
        window.location.href = result.stepUpUrl;
        return;
      }
      setError(result.error);
      return;
    }
    setNewCodes(result.codes);
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className={`w-2 h-2 rounded-full mt-1 flex-shrink-0 ${enrolled ? "bg-brand-green" : "bg-gray-300"}`} />
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
              Authenticator App
            </p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              {enrolled
                ? "Two-Factor Authentication Is Active."
                : "Not set up. Add an authenticator app for extra security."}
            </p>
          </div>
        </div>

        {enrolled ? (
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setConfirmReplace(true)}
            aria-haspopup="dialog"
            className="flex-shrink-0 text-xs font-semibold text-brand-green hover:text-brand-gold transition-colors"
          >
            Replace
          </button>
        ) : (
          // Plain anchor, NOT a button+router.push: enrollment is pure
          // navigation, so it must not depend on React hydration attaching an
          // onClick. The Next 16.2.6 `isAbsoluteUrl` hydration race (see
          // CLAUDE.md "Known issues") can leave client handlers unattached in
          // dev, which made "Set up" silently dead. A real href always works.
          <a
            href="/auth/mfa/enroll?next=/app/settings/security"
            className="flex-shrink-0 text-xs font-semibold text-brand-green hover:text-brand-gold transition-colors"
          >
            Set up →
          </a>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-4 py-3">
          {error}
        </p>
      )}

      {/* Recovery codes row — only shown when MFA is enrolled */}
      {enrolled && !newCodes && (
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8 flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
              Recovery Codes
            </p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              {unusedRecoveryCount > 0
                ? `${unusedRecoveryCount} unused code${unusedRecoveryCount === 1 ? "" : "s"} remaining.`
                : "No recovery codes saved. Generate a set in case you lose your device."}
            </p>
            {unusedRecoveryCount > 0 && unusedRecoveryCount <= 2 && (
              <p className="text-xs text-amber-700 mt-1">
                Running low — regenerate to get a fresh set of 8.
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setConfirmRegen(true)}
            className="flex-shrink-0 text-xs font-semibold text-brand-green hover:text-brand-gold transition-colors"
          >
            {unusedRecoveryCount > 0 ? "Regenerate" : "Generate"}
          </button>
        </div>
      )}

      {/* New codes display — shown one-time after regenerate */}
      {newCodes && (
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8">
          <RecoveryCodesDisplay
            codes={newCodes}
            onAcknowledge={() => { setNewCodes(null); router.refresh(); }}
            acknowledgeLabel="Done"
          />
        </div>
      )}

      {/* Regenerate confirmation */}
      {confirmRegen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            ref={regenTrapRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="regen-dialog-title"
            className="bg-white dark:bg-ink-800 rounded-2xl p-6 max-w-sm w-full shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <h2 id="regen-dialog-title" className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
              Regenerate recovery codes?
            </h2>
            <p className="text-sm text-gray-500 mb-6">
              Your existing unused codes will stop working immediately. You&apos;ll
              get 8 new codes — save them somewhere safe.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmRegen(false)}
                className="flex-1 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/5 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRegenerate}
                disabled={regenerating}
                className="flex-1 px-4 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50"
              >
                {regenerating ? "Generating…" : "Yes, regenerate"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Replace confirmation */}
      {confirmReplace && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mfa-dialog-title"
            aria-describedby="mfa-dialog-desc"
            className="bg-white dark:bg-ink-800 rounded-2xl p-6 max-w-sm w-full shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <h2 id="mfa-dialog-title" className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
              Replace authenticator?
            </h2>
            <p id="mfa-dialog-desc" className="text-sm text-gray-500 mb-6">
              Two-factor authentication is required on your account. We&apos;ll remove your current authenticator and take you straight to setting up a new one — have your new device ready. You&apos;ll get a fresh set of recovery codes too.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => { setConfirmReplace(false); triggerRef.current?.focus(); }}
                className="flex-1 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/5 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReplace}
                disabled={isPending}
                className="flex-1 px-4 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50"
              >
                {isPending ? "Removing…" : "Yes, replace"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

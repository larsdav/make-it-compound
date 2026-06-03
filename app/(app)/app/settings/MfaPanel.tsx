"use client";

import { useState, useTransition, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/auth/client";
import RecoveryCodesDisplay from "@/components/auth/RecoveryCodesDisplay";
import { regenerateRecoveryCodesAction } from "./recovery-codes-actions";

interface Props {
  enrolled:           boolean;
  factorId:           string | null;
  unusedRecoveryCount?: number;
}

export default function MfaPanel({ enrolled, factorId, unusedRecoveryCount = 0 }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirmRemove) return;
    const firstFocusable = dialogRef.current?.querySelector<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
    firstFocusable?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") { setConfirmRemove(false); triggerRef.current?.focus(); }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button, [href], input, [tabindex]:not([tabindex='-1'])")).filter(el => !el.hasAttribute("disabled"));
      if (focusable.length === 0) return;
      const first = focusable[0]!, last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [confirmRemove]);

  function handleEnroll() {
    router.push("/auth/mfa/enroll?next=/app/settings");
  }

  function handleRemove() {
    if (!factorId) return;
    setError(null);
    startTransition(async () => {
      const supabase = createClient();
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) {
        setError("Could not remove the authenticator. Please try again or contact support.");
        setConfirmRemove(false);
      } else {
        router.refresh();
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
          <div className={`w-2 h-2 rounded-full mt-1 flex-shrink-0 ${enrolled ? "bg-brand-green" : "bg-slate-300"}`} />
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-white">
              Authenticator app
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {enrolled
                ? "Two-factor authentication is active."
                : "Not set up. Add an authenticator app for extra security."}
            </p>
          </div>
        </div>

        {enrolled ? (
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setConfirmRemove(true)}
            aria-haspopup="dialog"
            className="flex-shrink-0 text-xs font-semibold text-rose-600 hover:text-rose-700 transition-colors"
          >
            Remove
          </button>
        ) : (
          <button
            type="button"
            onClick={handleEnroll}
            className="flex-shrink-0 text-xs font-semibold text-brand-green hover:text-brand-gold transition-colors"
          >
            Set up →
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
          {error}
        </p>
      )}

      {/* Recovery codes row — only shown when MFA is enrolled */}
      {enrolled && !newCodes && (
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-gray-800 flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-white">
              Recovery codes
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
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
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-gray-800">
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
            role="dialog"
            aria-modal="true"
            aria-labelledby="regen-dialog-title"
            className="bg-white dark:bg-gray-900 rounded-2xl p-6 max-w-sm w-full shadow-xl"
          >
            <h2 id="regen-dialog-title" className="text-lg font-bold text-brand-black dark:text-white mb-2">
              Regenerate recovery codes?
            </h2>
            <p className="text-sm text-slate-500 mb-6">
              Your existing unused codes will stop working immediately. You&apos;ll
              get 8 new codes — save them somewhere safe.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmRegen(false)}
                className="flex-1 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRegenerate}
                disabled={regenerating}
                className="flex-1 px-4 py-2.5 rounded-xl bg-brand-green text-white text-sm font-semibold hover:bg-emerald-800 transition-colors disabled:opacity-50"
              >
                {regenerating ? "Generating…" : "Yes, regenerate"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remove confirmation */}
      {confirmRemove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" aria-hidden="true">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mfa-dialog-title"
            aria-describedby="mfa-dialog-desc"
            className="bg-white dark:bg-gray-900 rounded-2xl p-6 max-w-sm w-full shadow-xl"
          >
            <h2 id="mfa-dialog-title" className="text-lg font-bold text-brand-black dark:text-white mb-2">
              Remove authenticator?
            </h2>
            <p id="mfa-dialog-desc" className="text-sm text-slate-500 mb-6">
              You&apos;ll still be able to sign in with a magic link, but you&apos;ll lose the extra security layer. You can re-enroll any time.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => { setConfirmRemove(false); triggerRef.current?.focus(); }}
                className="flex-1 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRemove}
                disabled={isPending}
                className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 transition-colors disabled:opacity-50"
              >
                {isPending ? "Removing…" : "Yes, remove"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

import { useState, useTransition, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

interface Props {
  enrolled: boolean;
  factorId: string | null;
}

export default function MfaPanel({ enrolled, factorId }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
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
        setError("Couldn't remove the authenticator. Please try again or contact support.");
        setConfirmRemove(false);
      } else {
        router.refresh();
      }
    });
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
        <p role="alert" className="mt-3 text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {error}
        </p>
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

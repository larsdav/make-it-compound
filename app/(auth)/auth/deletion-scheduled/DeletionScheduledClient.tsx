"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Props {
  email:           string;
  scheduledAt:     string;
  daysLeft:        number;
  formattedDate:   string;
}

export default function DeletionScheduledClient({ email, daysLeft, formattedDate }: Props) {
  const router = useRouter();
  const [busy, setBusy]   = useState<"cancel" | "signout" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    if (busy) return;
    setBusy("cancel");
    setError(null);
    try {
      const res = await fetch("/api/account/cancel-deletion", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { error?: string }).error ?? "Could not cancel deletion. Please try again.");
        setBusy(null);
        return;
      }
      router.push("/app");
      router.refresh();
    } catch {
      setError("Something went wrong. Please try again.");
      setBusy(null);
    }
  }

  async function signOut() {
    if (busy) return;
    setBusy("signout");
    try {
      await fetch("/api/auth/sign-out", { method: "POST" });
    } finally {
      window.location.href = "/";
    }
  }

  return (
    <div className="max-w-md w-full">
      <div className="bg-white dark:bg-ink-800 rounded-2xl shadow-sm p-8 text-center">
        <div className="w-16 h-16 rounded-full bg-rose-50 dark:bg-rose-950/40 flex items-center justify-center mx-auto mb-6 text-3xl" aria-hidden="true">
          ⏳
        </div>
        <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-3">
          Account Scheduled for Deletion
        </h1>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-2 leading-relaxed">
          Hi {email},
        </p>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-2 leading-relaxed">
          Your account will be permanently deleted on
        </p>
        <p className="text-base font-semibold text-brand-black dark:text-ink-50 mb-2">
          {formattedDate}
        </p>
        <p className="text-xs text-gray-400 mb-6">
          ({daysLeft} day{daysLeft === 1 ? "" : "s"} remaining)
        </p>

        {error && (
          <p className="mb-4 text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-3 py-2" role="alert">
            {error}
          </p>
        )}

        <div className="space-y-2">
          <button
            type="button"
            onClick={cancel}
            disabled={busy !== null}
            aria-disabled={busy !== null}
            className="w-full py-3 bg-brand-green dark:bg-pine-deep text-white rounded-xl font-semibold text-sm hover:bg-brand-green/90 transition-colors disabled:opacity-50"
          >
            {busy === "cancel" ? "Canceling…" : "Cancel deletion and keep my account"}
          </button>
          <button
            type="button"
            onClick={signOut}
            disabled={busy !== null}
            className="w-full py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-medium text-gray-500 dark:text-ink-50/65 hover:border-stone-300 dark:hover:border-white/15 transition-colors disabled:opacity-50"
          >
            {busy === "signout" ? "Signing out…" : "Sign Out and Continue with Deletion"}
          </button>
        </div>

        <p className="text-xs text-gray-400 mt-6 leading-relaxed">
          After {formattedDate}, your transactions, accounts, budgets, goals, and
          any linked bank connections will be permanently erased. This cannot be undone.
        </p>
      </div>
    </div>
  );
}

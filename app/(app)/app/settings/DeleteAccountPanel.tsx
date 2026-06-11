"use client";

import { useState } from "react";
import { logClientError } from "@/lib/log-client";

export default function DeleteAccountPanel() {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const CONFIRM_PHRASE = "delete my account";
  const ready = confirm === CONFIRM_PHRASE;

  async function handleDelete() {
    if (!ready || loading) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: CONFIRM_PHRASE }),
      });

      if (res.redirected) {
        window.location.href = res.url;
        return;
      }

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          stepUpUrl?: string;
        };
        // Step-up challenge — bounce the user through MFA verify; they'll
        // land back here and can retry.
        if (data.stepUpUrl) {
          window.location.href = data.stepUpUrl;
          return;
        }
        setError(data.error ?? "Deletion failed. Please try again or contact support.");
      }
    } catch (e) {
      logClientError("account.delete_request_failed", e, { module: "settings.delete-account" });
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-4">
        Schedule your account for deletion. We&apos;ll wait 7 days before permanently
        erasing your data — you can cancel any time during that window. After
        the grace period, your transactions, accounts, budgets, goals, and any
        bank connections will be permanently removed.
      </p>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="px-4 py-2 text-sm font-semibold text-rose-600 border border-rose-200 dark:border-rose-800 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
        >
          Delete My Account
        </button>
      ) : (
        <div className="border border-rose-200 dark:border-rose-800 rounded-xl p-5 space-y-4 bg-rose-50/40 dark:bg-rose-950/30">
          <div>
            <p className="text-sm font-semibold text-rose-700 dark:text-rose-400 mb-1">After the 7-day grace period, this will permanently delete:</p>
            <ul className="text-sm text-rose-600 dark:text-rose-400 list-disc list-inside space-y-0.5 opacity-80">
              <li>All transactions and financial history</li>
              <li>All accounts, budgets, goals, and debts</li>
              <li>All linked bank connections (disconnected from Plaid)</li>
              <li>Your profile and account credentials</li>
            </ul>
            <p className="text-xs text-rose-600 dark:text-rose-400 mt-2 opacity-80">
              You&apos;ll receive a confirmation email and be signed out everywhere.
              Sign back in within 7 days to cancel.
            </p>
          </div>

          <div>
            <label htmlFor="delete-confirm-input" className="block text-xs font-semibold text-gray-600 dark:text-ink-50/65 mb-1.5">
              Type <span className="font-mono text-rose-600">{CONFIRM_PHRASE}</span> to confirm
            </label>
            <input
              id="delete-confirm-input"
              type="text"
              value={confirm}
              onChange={e => setConfirm(e.target.value)}
              placeholder={CONFIRM_PHRASE}
              autoComplete="off"
              aria-required="true"
              aria-describedby="delete-confirm-hint"
              className="w-full px-3 py-2 text-sm border border-stone-200 dark:border-white/5 rounded-lg bg-white dark:bg-ink-800 text-brand-black dark:text-ink-50 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-400"
              disabled={loading}
            />
            <p id="delete-confirm-hint" className="sr-only">
              You must type the exact phrase &ldquo;{CONFIRM_PHRASE}&rdquo; to enable the delete button
            </p>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400" role="alert">{error}</p>
          )}

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => { setOpen(false); setConfirm(""); setError(null); }}
              disabled={loading}
              className="px-4 py-2 text-sm font-semibold text-gray-600 dark:text-ink-50/80 border border-stone-200 dark:border-white/5 rounded-xl hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleDelete}
              disabled={!ready || loading}
              aria-disabled={!ready || loading}
              aria-describedby={!ready ? "delete-confirm-hint" : undefined}
              className="px-4 py-2 text-sm font-semibold text-white bg-rose-600 rounded-xl hover:bg-rose-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {loading ? "Scheduling…" : "Schedule deletion"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

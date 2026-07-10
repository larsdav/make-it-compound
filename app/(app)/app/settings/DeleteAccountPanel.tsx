"use client";

import { useState } from "react";
import { logClientError } from "@/lib/log-client";
import Alert from "@/components/ui/Alert";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

const CONFIRM_PHRASE = "delete my account";

export default function DeleteAccountPanel() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    if (loading) return;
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
        if (data.error) logClientError("account.delete_failed", new Error(data.error), { module: "settings.delete-account" });
        setError("Deletion failed. Please try again or contact support.");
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

      <button
        type="button"
        onClick={() => setOpen(true)}
        className="px-4 py-2 text-sm font-semibold text-rose-600 border border-rose-200 dark:border-rose-800 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
      >
        Delete My Account
      </button>

      <ConfirmDialog
        open={open}
        onClose={() => { setOpen(false); setError(null); }}
        onConfirm={handleDelete}
        title="Delete your account?"
        confirmLabel={loading ? "Scheduling…" : "Schedule deletion"}
        confirmPhrase={CONFIRM_PHRASE}
        loading={loading}
      >
        <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">
          After the 7-day grace period, this will permanently delete:
        </p>
        <ul className="list-disc list-inside space-y-0.5">
          <li>All transactions and financial history</li>
          <li>All accounts, budgets, goals, and debts</li>
          <li>All linked bank connections (disconnected from Plaid)</li>
          <li>Your profile and account credentials</li>
        </ul>
        <p className="mt-2">
          You&apos;ll receive a confirmation email and be signed out everywhere.
          Sign back in within 7 days to cancel.
        </p>
        {error && (
          <div className="mt-3">
            <Alert variant="danger">{error}</Alert>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}

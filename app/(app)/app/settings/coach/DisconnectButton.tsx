"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function DisconnectButton() {
  const router = useRouter();
  const [busy, setBusy]         = useState(false);
  const [confirming, setConfirming] = useState(false);

  async function disconnect() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/coach/disconnect", { method: "POST" });
      router.refresh();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (confirming) {
    return (
      <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-4 space-y-3">
        <p className="text-sm font-semibold text-rose-800 dark:text-rose-300">Remove this coach?</p>
        <p className="text-xs text-rose-700 dark:text-rose-400 leading-relaxed">
          Your coach loses access to your data immediately. Your Compound account and all your data are unaffected.
        </p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Note: your coach&apos;s private session notes are their own records and are not deleted when you disconnect.
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={disconnect}
            disabled={busy}
            className="px-4 py-2 text-sm font-semibold text-white bg-rose-600 rounded-xl hover:bg-rose-700 disabled:opacity-50"
          >
            {busy ? "Removing…" : "Yes, remove coach"}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={busy}
            className="px-4 py-2 text-sm font-semibold text-gray-600 dark:text-ink-50/80 border border-stone-200 dark:border-white/5 rounded-xl hover:bg-stone-50 dark:hover:bg-ink-750 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className="px-4 py-2 text-sm font-semibold text-rose-600 border border-rose-200 dark:border-rose-800 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
    >
      Remove coach
    </button>
  );
}

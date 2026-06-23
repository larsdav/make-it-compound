"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";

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
      <Alert variant="danger" title="Remove this coach?">
        <div className="space-y-3">
          <p className="leading-relaxed">
            Your coach loses access to your data immediately. Your Compound account and all your data are unaffected.
          </p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
            Note: your coach&apos;s private session notes are their own records and are not deleted when you disconnect.
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={disconnect}
              loading={busy}
              disabled={busy}
            >
              {busy ? "Removing…" : "Yes, remove coach"}
            </Button>
            <Button
              type="button"
              variant="neutral"
              size="sm"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      </Alert>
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

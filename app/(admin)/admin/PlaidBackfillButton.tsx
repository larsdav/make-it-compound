"use client";

import { useState } from "react";
import { toast } from "sonner";

interface BackfillResult {
  enqueued: number;
  items: Array<{ plaidItemId: string; jobId: string | null; alreadyQueued: boolean }>;
  reason?: string;
}

export function PlaidBackfillButton() {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<BackfillResult | null>(null);

  async function run() {
    if (loading) return;
    if (!confirm("Reset cursor + re-pull 24 months of Plaid history for YOUR own account? Existing rows are preserved (idempotent upsert).")) return;
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch("/api/admin/plaid/backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as BackfillResult & { error?: string };
      if (!res.ok) {
        toast.error(json.error ?? "Backfill failed");
        return;
      }
      setResult(json);
      if (json.enqueued === 0) {
        toast.info(json.reason === "no_active_items" ? "No active Plaid items." : "Nothing enqueued.");
      } else {
        toast.success(`Enqueued ${json.enqueued} item${json.enqueued === 1 ? "" : "s"}. Sync runs on next process tick.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-10">
      <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Plaid history backfill</h2>
      <p className="text-xs text-slate-500 mb-4">
        Resets cursor to NULL on every active Plaid item for your own user, then enqueues a manual
        sync. The next process tick falls through to <code>initialSync</code> and pulls 24 months.
        Idempotent — existing rows survive via UPSERT, manual categories preserved via COALESCE.
      </p>
      <button
        type="button"
        onClick={run}
        disabled={loading}
        className="px-4 py-2 rounded-lg bg-brand-black text-white text-sm font-semibold hover:bg-stone-800 disabled:opacity-50"
      >
        {loading ? "Enqueueing…" : "Backfill my own history"}
      </button>
      {result && (
        <div className="mt-4 text-xs text-slate-500">
          Enqueued {result.enqueued} item{result.enqueued === 1 ? "" : "s"}.
          {result.items.length > 0 && (
            <ul className="mt-2 space-y-0.5 font-mono">
              {result.items.map((i) => (
                <li key={i.plaidItemId}>
                  {i.plaidItemId.slice(0, 12)}… — {i.alreadyQueued ? "already queued" : `job ${i.jobId?.slice(0, 8)}…`}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

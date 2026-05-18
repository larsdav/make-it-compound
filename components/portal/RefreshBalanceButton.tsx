"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

/**
 * On-demand balance-refresh button. Hits POST /api/plaid/refresh-balance
 * for the given Plaid item, then router.refresh() to pull the updated
 * cached values back into the server-rendered view.
 *
 * Used on the accounts page next to the institution name. Page renders
 * always show the cached balance + a "Last updated X ago" label;
 * clicking this is the only path that calls Plaid.
 */
export default function RefreshBalanceButton({ itemId }: { itemId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function refresh() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/plaid/refresh-balance", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ itemId }),
      });
      if (res.status === 429) {
        toast.error("Too many refresh attempts. Try again in a minute.");
        return;
      }
      if (res.status === 409) {
        toast.error("This bank needs to be re-connected — refresh skipped.");
        return;
      }
      if (!res.ok) {
        toast.error("Couldn't refresh balance. Please try again.");
        return;
      }
      const data = await res.json() as { accountsUpdated: number };
      toast.success(`Refreshed ${data.accountsUpdated} account${data.accountsUpdated === 1 ? "" : "s"}`);
      router.refresh();
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={refresh}
      disabled={busy}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 border border-stone-200 dark:border-gray-700 hover:border-brand-green hover:text-brand-green transition-colors disabled:opacity-50"
      aria-label="Refresh balance from bank"
    >
      <svg
        className={`w-3 h-3 ${busy ? "animate-spin" : ""}`}
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
      </svg>
      {busy ? "Refreshing…" : "Refresh"}
    </button>
  );
}

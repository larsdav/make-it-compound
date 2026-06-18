"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  setMerchantAutomapAction,
  type MerchantAutomapActionResult,
} from "@/app/(app)/_actions/merchant-automap";
import type { MerchantAutomapListEntry } from "@/lib/budget-methods/merchant-automap";

const inputCls =
  "px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green";

/**
 * Manage which merchants are never auto-categorized — "everything stores"
 * (Amazon, eBay, …) that sell across too many categories for any single budget
 * target to be right. Abstained merchants always land in the manual review
 * queue. Defaults are seeded and can be toggled back on; users can add their
 * own. (2026-06-18.)
 */
export default function MerchantAutomapManager({
  initial,
}: {
  initial: MerchantAutomapListEntry[];
}) {
  const [entries, setEntries] = useState<MerchantAutomapListEntry[]>(initial);
  const [newMerchant, setNewMerchant] = useState("");
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function applyResult(result: MerchantAutomapActionResult) {
    if (result.ok) setEntries(result.merchants);
    else toast.error(result.error);
  }

  function toggle(entry: MerchantAutomapListEntry) {
    setPendingKey(entry.merchantNormalized);
    startTransition(async () => {
      const result = await setMerchantAutomapAction({
        merchant: entry.merchantLabel,
        abstain:  !entry.abstain,
      });
      applyResult(result);
      setPendingKey(null);
    });
  }

  function add() {
    const merchant = newMerchant.trim();
    if (!merchant) return;
    setPendingKey("__add__");
    startTransition(async () => {
      const result = await setMerchantAutomapAction({ merchant, abstain: true });
      applyResult(result);
      setNewMerchant("");
      setPendingKey(null);
    });
  }

  const abstained = entries.filter((e) => e.abstain);
  const autoMapped = entries.filter((e) => !e.abstain);

  return (
    <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 p-5 space-y-5">
      <div>
        <h2 className="text-lg font-bold text-brand-black dark:text-ink-50">Never auto-categorize</h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
          Some stores (like Amazon) sell across so many categories that no single budget
          envelope or category is ever right. These merchants are left for you to assign
          on each transaction instead of being guessed automatically.
        </p>
      </div>

      {/* Add a merchant */}
      <div className="flex gap-2">
        <input
          type="text"
          value={newMerchant}
          onChange={(e) => setNewMerchant(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") add(); }}
          placeholder="Add a merchant (e.g. Amazon)"
          className={`${inputCls} flex-1`}
          aria-label="Merchant to never auto-categorize"
        />
        <button
          type="button"
          onClick={add}
          disabled={!newMerchant.trim() || pendingKey === "__add__"}
          className="px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white disabled:opacity-50"
        >
          Add
        </button>
      </div>

      {/* Abstained list */}
      {abstained.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 dark:text-ink-50/45">
            Always manual
          </p>
          <ul className="divide-y divide-stone-100 dark:divide-white/5">
            {abstained.map((e) => (
              <li key={e.merchantNormalized} className="flex items-center justify-between py-2.5">
                <span className="text-sm text-brand-black dark:text-ink-50">
                  {e.merchantLabel}
                  {e.isDefault && (
                    <span className="ml-2 text-xs text-gray-400 dark:text-ink-50/45">default</span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => toggle(e)}
                  disabled={pendingKey === e.merchantNormalized}
                  className="text-sm font-medium text-brand-green dark:text-mint hover:underline disabled:opacity-50"
                >
                  Auto-categorize
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Re-enabled defaults */}
      {autoMapped.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 dark:text-ink-50/45">
            Auto-categorized
          </p>
          <ul className="divide-y divide-stone-100 dark:divide-white/5">
            {autoMapped.map((e) => (
              <li key={e.merchantNormalized} className="flex items-center justify-between py-2.5">
                <span className="text-sm text-gray-600 dark:text-ink-50/70">{e.merchantLabel}</span>
                <button
                  type="button"
                  onClick={() => toggle(e)}
                  disabled={pendingKey === e.merchantNormalized}
                  className="text-sm font-medium text-gray-500 dark:text-ink-50/60 hover:underline disabled:opacity-50"
                >
                  Never auto-categorize
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  setMerchantAutomapAction,
  type MerchantAutomapActionResult,
} from "@/app/(app)/_actions/merchant-automap";
import type { MerchantAutomapListEntry } from "@/lib/budget-methods/merchant-automap";
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

/**
 * Manage which merchants are never auto-categorized — "everything stores"
 * (Amazon, eBay, …) that sell across too many categories for any single budget
 * target to be right. Abstained merchants always land in the manual review
 * queue. Defaults are seeded and can be toggled back on; users can add their
 * own. (2026-06-18.) Lives on its own settings page (/app/settings/auto-categorize)
 * so the control is discoverable rather than buried at the bottom of Rules.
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
      try {
        const result = await setMerchantAutomapAction({
          merchant: entry.merchantLabel,
          abstain:  !entry.abstain,
        });
        applyResult(result);
      } catch (err) {
        // The list is only replaced from a successful result, so the row keeps
        // showing its real state — nothing to roll back.
        logClientError("settings.merchant_automap_toggle_failed", err, { module: "app.merchant-automap" });
        toastActionError(err, "Couldn't update that merchant. Check your connection and try again.");
      } finally {
        setPendingKey(null);
      }
    });
  }

  function add() {
    const merchant = newMerchant.trim();
    if (!merchant) return;
    setPendingKey("__add__");
    startTransition(async () => {
      try {
        const result = await setMerchantAutomapAction({ merchant, abstain: true });
        applyResult(result);
        setNewMerchant("");   // cleared only on success, so a failed add keeps the typed name
      } catch (err) {
        logClientError("settings.merchant_automap_add_failed", err, { module: "app.merchant-automap" });
        toastActionError(err, "Couldn't add that merchant. Check your connection and try again — the name you typed is still here.");
      } finally {
        setPendingKey(null);
      }
    });
  }

  const abstained = entries.filter((e) => e.abstain);
  const autoMapped = entries.filter((e) => !e.abstain);

  return (
    <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 p-5 space-y-5">
      {/* Add a merchant */}
      <div className="flex gap-2 items-start">
        <div className="flex-1">
          <Input
            type="text"
            value={newMerchant}
            onChange={(e) => setNewMerchant(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") add(); }}
            placeholder="Add a merchant (e.g. Amazon)"
            aria-label="Merchant to never auto-categorize"
          />
        </div>
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={add}
          loading={pendingKey === "__add__"}
          disabled={!newMerchant.trim()}
        >
          Add
        </Button>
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

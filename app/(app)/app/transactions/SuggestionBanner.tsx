"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { bulkUpdateTransactionCategory } from "@/app/(app)/actions";

/**
 * Smart bulk-suggestion banner shown above the transaction list.
 *
 * When the page detects a meaningful pattern — N+ transactions for the
 * same merchant the AI tagged with the same category, and no rule yet —
 * surface a one-tap "Apply to all" affordance. Tapping calls the existing
 * bulkUpdateTransactionCategory action, which runs each row through the
 * canonical updateTransactionCategory path (writing rules, back-applying
 * pass-through amount-bound logic from migration 0019).
 *
 * Dismissable per render — once a session, hide it. Local state, no
 * server roundtrip; user can always re-trigger by refreshing.
 */
interface Props {
  merchantLabel: string;
  categoryName:  string;
  categoryId:    string;
  ids:           string[];
}

export default function SuggestionBanner({ merchantLabel, categoryName, categoryId, ids }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [dismissed, setDismissed]  = useState(false);

  if (dismissed) return null;

  function applyAll() {
    startTransition(async () => {
      const res = await bulkUpdateTransactionCategory(ids, categoryId);
      if ((res as { error?: string } | null)?.error) {
        toast.error((res as { error?: string }).error ?? "Couldn't apply");
        return;
      }
      toast.success(`${ids.length} ${merchantLabel} transactions categorized as ${categoryName}.`);
      setDismissed(true);
      router.refresh();
    });
  }

  return (
    <div
      role="region"
      aria-label="Bulk categorization suggestion"
      className="mb-4 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-2xl p-4 flex flex-wrap sm:flex-nowrap items-center gap-3"
    >
      <span className="text-xl shrink-0" aria-hidden="true">✨</span>
      <p className="flex-1 text-sm text-emerald-900 dark:text-emerald-200 leading-snug min-w-0">
        <strong className="font-semibold">{ids.length} {merchantLabel} transactions</strong>{" "}
        look like <strong className="font-semibold">{categoryName}</strong>. Apply to all?
      </p>
      <div className="flex gap-2 shrink-0">
        <button
          type="button"
          onClick={applyAll}
          disabled={pending}
          aria-busy={pending}
          className="px-3 py-1.5 rounded-lg bg-brand-green text-white text-xs font-semibold hover:bg-emerald-800 transition-colors disabled:opacity-50 min-h-[36px]"
        >
          {pending ? "Applying…" : "Apply to all"}
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss suggestion"
          className="px-3 py-1.5 rounded-lg bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 text-xs font-medium text-slate-500 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors min-h-[36px]"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

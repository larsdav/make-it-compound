"use client";

import { useSyncExternalStore, useTransition } from "react";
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
 * Dismissal persists per (merchant, category) in localStorage so it
 * doesn't reappear after refresh. A *different* suggestion (new merchant
 * or new category) still surfaces normally.
 */
interface Props {
  merchantLabel: string;
  categoryName:  string;
  categoryId:    string;
  ids:           string[];
}

const STORAGE_KEY = "mic-txn-suggestion-dismissed";
const EVENT       = "mic:txn-suggestion-dismissed-change";

function dismissalKey(merchantLabel: string, categoryId: string): string {
  return `${merchantLabel.toLowerCase().trim()}::${categoryId}`;
}

function readDismissed(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string"));
  } catch {
    return new Set();
  }
}

function writeDismissed(set: Set<string>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(set)));
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void): () => void {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export default function SuggestionBanner({ merchantLabel, categoryName, categoryId, ids }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const key = dismissalKey(merchantLabel, categoryId);
  // SSR: report as dismissed so the banner doesn't flash before hydration
  // reveals the real preference.
  const dismissed = useSyncExternalStore(
    subscribe,
    () => readDismissed().has(key),
    () => true,
  );

  function dismiss() {
    const set = readDismissed();
    set.add(key);
    writeDismissed(set);
  }

  if (dismissed) return null;

  function applyAll() {
    startTransition(async () => {
      const res = await bulkUpdateTransactionCategory(ids, categoryId);
      if ((res as { error?: string } | null)?.error) {
        toast.error((res as { error?: string }).error ?? "Could not apply");
        return;
      }
      toast.success(`${ids.length} ${merchantLabel} transactions categorized as ${categoryName}.`);
      dismiss();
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
          className="px-3 py-1.5 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50 min-h-[36px]"
        >
          {pending ? "Applying…" : "Apply to all"}
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss suggestion"
          className="px-3 py-1.5 rounded-lg bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 text-xs font-medium text-gray-500 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors min-h-[36px]"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

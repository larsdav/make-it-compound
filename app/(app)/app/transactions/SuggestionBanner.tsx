"use client";

import { useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { bulkUpdateTransactionCategory } from "@/app/(app)/actions";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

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
      try {
        const res = await bulkUpdateTransactionCategory(ids, categoryId);
        if ((res as { error?: string } | null)?.error) {
          toast.error((res as { error?: string }).error ?? "Could not apply");
          return;
        }
        toast.success(`${ids.length} ${merchantLabel} transactions categorized as ${categoryName}.`);
        dismiss();
        router.refresh();
      } catch (err) {
        // dismiss() only runs on success, so the banner stays up for a retry
        // rather than disappearing as if the bulk categorize had landed.
        logClientError("transactions.suggestion_apply_failed", err, { module: "app.suggestion-banner", count: ids.length });
        toastActionError(err, "Couldn't categorize those transactions. Check your connection and try again.");
      }
    });
  }

  return (
    <Alert
      variant="success"
      role="status"
      icon={<span className="text-base" aria-hidden="true">✨</span>}
      onDismiss={dismiss}
    >
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
        <p className="flex-1 min-w-0 leading-snug">
          <strong className="font-semibold">{ids.length} {merchantLabel} transactions</strong>{" "}
          look like <strong className="font-semibold">{categoryName}</strong>. Apply to all?
        </p>
        <Button
          type="button"
          variant="primary"
          onClick={applyAll}
          loading={pending}
          className="px-3 py-1.5 rounded-lg text-xs min-h-[36px] shrink-0"
        >
          {pending ? "Applying…" : "Apply to all"}
        </Button>
      </div>
    </Alert>
  );
}

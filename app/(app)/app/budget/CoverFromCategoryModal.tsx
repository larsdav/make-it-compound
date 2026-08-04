"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { coverFromCategory } from "@/app/(app)/actions";
import { logClientError } from "@/lib/log-client";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import Button from "@/components/ui/Button";
import { toastActionError } from "@/lib/errors/stale-deployment";

interface BudgetRow {
  id:           string;
  category_id:  string;
  amount_cents: number;
  categories:   { id: string; name: string; icon: string | null; color: string | null; is_income: boolean } | null;
}

interface Props {
  open:           boolean;
  onClose:        () => void;
  toRow:          BudgetRow;
  /** Same-month budgets for every OTHER expense category — the source
   *  candidates the user can pull from. Filtered by the caller. */
  fromCandidates: BudgetRow[];
  /** Amount the user is short by (default suggested amount). */
  defaultShortCents: number;
  /** How much has already been spent in the destination category this
   *  month. Surfaced in the success toast so users understand a "cover"
   *  is a budget rebalance — it does NOT magically restore the dollars
   *  they already spent. */
  toSpentCents?:  number;
  month:          string; // YYYY-MM-01
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function CoverFromCategoryModal({
  open, onClose, toRow, fromCandidates, defaultShortCents, toSpentCents, month,
}: Props) {
  const router = useRouter();
  const [fromId, setFromId]   = useState<string>(fromCandidates[0]?.category_id ?? "");
  const [amount, setAmount]   = useState<string>(((defaultShortCents > 0 ? defaultShortCents : 0) / 100).toFixed(2));
  const [saving, setSaving]   = useState(false);
  const [note, setNote]       = useState("");
  const trapRef = useFocusTrap(open, onClose);

  if (!open) return null;

  const sortedCandidates = [...fromCandidates].sort((a, b) =>
    (a.categories?.name ?? "").localeCompare(b.categories?.name ?? "", undefined, { sensitivity: "base" }),
  );
  const fromRow = fromCandidates.find((r) => r.category_id === fromId);
  const amountCents = Math.round(parseFloat(amount || "0") * 100);
  const overshoot = fromRow ? amountCents > fromRow.amount_cents : false;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!fromRow) return;
    if (amountCents <= 0) {
      toast.error("Enter an amount greater than $0.");
      return;
    }
    if (overshoot) {
      toast.error("Source category doesn't have that much budgeted.");
      return;
    }
    setSaving(true);
    let res: Awaited<ReturnType<typeof coverFromCategory>>;
    try {
      res = await coverFromCategory({
        month,
        from_category_id: fromRow.category_id,
        to_category_id:   toRow.category_id,
        amount_cents:     amountCents,
        note:             note.trim() || undefined,
      });
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC) — clear saving
      // so the button isn't stuck on "Moving…".
      logClientError("budget.cover_failed", e, { module: "budget.cover" });
      setSaving(false);
      toastActionError(e, "Couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSaving(false);
    if (res?.error) {
      toast.error(res.error);
      return;
    }
    // Plain-language wrap-up: name the new budget total and what's
    // actually available to spend, so the user doesn't think the move
    // somehow restored already-spent cash.
    const toName = toRow.categories?.name ?? "category";
    const newBudget = toRow.amount_cents + amountCents;
    const spent = toSpentCents ?? 0;
    const remaining = Math.max(0, newBudget - spent);
    toast.success(
      `${toName} budget now ${fmt(newBudget)} — ${fmt(spent)} spent, ${fmt(remaining)} left to use this month`,
    );
    onClose();
    router.refresh();
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cover-modal-title"
    >
      <div
        ref={trapRef}
        className="bg-white dark:bg-ink-800 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-xl p-6 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <div>
            <p className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-1">Rebalance Budget</p>
            <h2 id="cover-modal-title" className="text-lg font-bold text-brand-black dark:text-ink-50">
              Cover {toRow.categories?.icon} {toRow.categories?.name ?? "Category"}
            </h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">
              Shifts budget dollars from one category to another. It doesn&apos;t
              move real money — your account balances and spent totals stay
              the same.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-gray-400 hover:text-brand-black dark:hover:text-ink-50"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {fromCandidates.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            No other budgeted categories this month to move money from. Try
            adding more categories to your budget first.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="cover-from-cat" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">
                Take from
              </label>
              <select
                id="cover-from-cat"
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
              >
                {sortedCandidates.map((c) => (
                  <option key={c.category_id} value={c.category_id}>
                    {c.categories?.icon} {c.categories?.name} — {fmt(c.amount_cents)} budgeted
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="cover-amount" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">
                Amount
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">$</span>
                <input
                  id="cover-amount"
                  type="text" inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className={`w-full pl-7 pr-3 py-2 border rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green ${overshoot ? "border-rose-400" : "border-stone-200 dark:border-white/5"}`}
                />
              </div>
              {overshoot && fromRow && (
                <p className="mt-1 text-xs text-rose-500">Source only has {fmt(fromRow.amount_cents)} budgeted.</p>
              )}
            </div>

            <div>
              <label htmlFor="cover-note" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">
                Note (optional)
              </label>
              <input
                id="cover-note"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                placeholder="e.g. unexpected vet bill"
                className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 px-4 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-medium text-brand-black dark:text-ink-50 hover:bg-stone-50 dark:hover:bg-ink-750"
              >
                Cancel
              </button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                className="flex-1"
                disabled={overshoot || amountCents <= 0}
                loading={saving}
              >
                {saving ? "Moving…" : `Move ${fmt(amountCents || 0)}`}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import CategoryOptions from "@/components/app/CategoryOptions";
import PickerOptions from "@/components/app/PickerOptions";
import { type RecentPickKind } from "@/lib/ui/category-sort";

/**
 * Category-links manager on /app/budget (migration 0098 — the
 * single-dropdown unification). Lists the budget's ledger-category→bucket
 * links ("Dining → Eating out"), lets the user re-point one (the row's
 * bucket select POSTs an overwrite), remove one, or add a new one.
 *
 * Renders for the four mapping-table methods only (the server gates).
 * Household partners may manage links (read-plus-categorize — same stance
 * as the mapping writes; rows persist under the budget owner server-side).
 * A link whose category was archived or whose bucket was deleted is shown
 * with an "(archived)" pin — inert at apply time, removable here, never
 * auto-deleted.
 */

export type LinkMethod = "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope";

/** What a bucket is called in this method's own vocabulary. */
const BUCKET_NOUN: Record<LinkMethod, string> = {
  zero_based:          "budget category",
  fifty_thirty_twenty: "bucket",
  custom:              "bucket",
  envelope:            "envelope",
};

/** Recent-picks kind for the bucket select; 50/30/20's three fixed buckets
 *  keep their semantic order with no Recent group. */
const PICKER_KIND: Record<LinkMethod, RecentPickKind | null> = {
  zero_based:          "zero-based-categories",
  fifty_thirty_twenty: null,
  custom:              "custom-buckets",
  envelope:            "envelopes",
};

export interface CategoryLinkRow {
  categoryId:   string;
  categoryName: string;
  categoryIcon: string | null;
  /** Linked category no longer offered to pickers — link is inert. */
  categoryArchived: boolean;
  targetId:     string;
  /** Null when the bucket was soft-deleted/archived — link is inert. */
  targetName:   string | null;
}

interface Props {
  method:      LinkMethod;
  methodLabel: string;
  links:       CategoryLinkRow[];
  /** Active picker categories (A-Z handled by CategoryOptions). */
  categories:  { id: string; name: string; icon: string | null }[];
  /** Live assignable buckets, A-Z from the server. */
  buckets:     { id: string; name: string }[];
}

export default function CategoryLinksCard({ method, methodLabel, links, categories, buckets }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [addCategoryId, setAddCategoryId] = useState("");
  const [addTargetId, setAddTargetId] = useState("");

  const noun = BUCKET_NOUN[method];
  const pickerKind = PICKER_KIND[method];
  const linkedIds = new Set(links.map((l) => l.categoryId));
  const addableCategories = categories.filter((c) => !linkedIds.has(c.id));

  async function save(categoryId: string, targetId: string, categoryName: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/method-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, targetId }),
      });
      if (!res.ok) {
        toast.error("Could not save the link");
        return;
      }
      const body = (await res.json().catch(() => null)) as { backApplied?: number } | null;
      const filled = body?.backApplied ?? 0;
      const bucketName = buckets.find((b) => b.id === targetId)?.name ?? "the " + noun;
      toast.success(
        filled > 0
          ? `Linked — ${categoryName} now fills ${bucketName} (${filled} this month updated)`
          : `Linked — picking ${categoryName} now also assigns ${bucketName}`,
      );
      setAddCategoryId("");
      setAddTargetId("");
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(categoryId: string, categoryName: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/method-links", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId }),
      });
      if (!res.ok) {
        toast.error("Could not remove the link");
        return;
      }
      toast.success(`Link removed — ${categoryName} no longer auto-assigns. Existing transactions keep their ${noun}.`);
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const selectClass =
    "px-2.5 py-1.5 border border-stone-200 dark:border-white/5 rounded-lg text-xs bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-1 focus:ring-brand-green disabled:opacity-50";

  return (
    <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 shadow-sm px-5 py-4 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-brand-black dark:text-ink-50">Category Links</h3>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 leading-relaxed">
          One dropdown instead of two: link a category to a {noun} and setting a
          transaction&apos;s category also assigns the {noun}. You can still override any
          single transaction from its {methodLabel} chip.
        </p>
      </div>

      {links.length > 0 && (
        <ul className="divide-y divide-stone-100 dark:divide-white/8">
          {links.map((l) => (
            <li key={l.categoryId} className="py-2 flex items-center gap-2">
              <span className="flex-1 min-w-0 text-sm text-brand-black dark:text-ink-50 truncate">
                {l.categoryIcon ? `${l.categoryIcon} ` : ""}{l.categoryName}
                {l.categoryArchived && (
                  <span className="text-xs text-gray-400 dark:text-ink-50/50"> (archived)</span>
                )}
              </span>
              <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 text-xs shrink-0">→</span>
              <select
                aria-label={`${l.categoryName} goes to`}
                value={l.targetId}
                disabled={busy}
                onChange={(e) => { if (e.target.value) void save(l.categoryId, e.target.value, l.categoryName); }}
                className={`${selectClass} max-w-44`}
              >
                {/* Dead target — pin it so the select doesn't lie. */}
                {!buckets.some((b) => b.id === l.targetId) && (
                  <option value={l.targetId}>{l.targetName ?? "Archived"} (archived)</option>
                )}
                {pickerKind ? (
                  <PickerOptions items={buckets} kind={pickerKind} allLabel={`All ${noun}s`} />
                ) : (
                  buckets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)
                )}
              </select>
              <button
                type="button"
                onClick={() => void remove(l.categoryId, l.categoryName)}
                disabled={busy}
                aria-label={`Remove the ${l.categoryName} link`}
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-gray-300 dark:text-ink-50/40 hover:text-rose-500 disabled:opacity-30 transition-colors shrink-0"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <select
          aria-label="Category to link"
          value={addCategoryId}
          disabled={busy || addableCategories.length === 0}
          onChange={(e) => setAddCategoryId(e.target.value)}
          className={`${selectClass} min-w-36`}
        >
          <option value="">{addableCategories.length === 0 ? "All categories linked" : "Pick a category…"}</option>
          <CategoryOptions categories={addableCategories} />
        </select>
        <span aria-hidden="true" className="text-gray-300 dark:text-ink-50/40 text-xs">→</span>
        <select
          aria-label={`${noun} to assign`}
          value={addTargetId}
          disabled={busy}
          onChange={(e) => setAddTargetId(e.target.value)}
          className={`${selectClass} min-w-36`}
        >
          <option value="">Pick a {noun}…</option>
          {pickerKind ? (
            <PickerOptions items={buckets} kind={pickerKind} allLabel={`All ${noun}s`} />
          ) : (
            buckets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)
          )}
        </select>
        <button
          type="button"
          disabled={busy || !addCategoryId || !addTargetId}
          onClick={() => {
            const cat = categories.find((c) => c.id === addCategoryId);
            if (cat) void save(addCategoryId, addTargetId, cat.name);
          }}
          className="px-3 py-1.5 bg-brand-green dark:bg-pine-deep text-white rounded-lg text-xs font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen disabled:opacity-50 transition-colors"
        >
          Add link
        </button>
      </div>
    </div>
  );
}

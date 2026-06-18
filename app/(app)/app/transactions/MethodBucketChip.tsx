"use client";

/**
 * Method bucket chip — shows which method bucket/category a transaction is
 * assigned to under the viewer's budget method, and (for the four
 * mapping-table methods) lets the user assign/correct it inline.
 *
 * A manual pick POSTs to the method's mappings route (manual wins over AI —
 * specs/budget-methods.md). Categories stay the ledger taxonomy underneath;
 * this only writes the METHOD layer. Partner view may assign (Gap 2 —
 * read-plus-categorize): the server writes the row under the budget owner.
 *
 * Single-dropdown unification (migration 0098): after a manual assign on a
 * categorized transaction, a toast offers "Always put <category> in
 * <bucket>" — accepting creates a category link so the CATEGORY dropdown
 * becomes the only control this pairing ever needs again (the chip stays as
 * display + per-row override).
 *
 * Options render through PickerOptions (A-Z + "Recent" group) for the
 * dynamic-list methods; 50/30/20 keeps its semantic needs/wants/savings
 * order.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import PickerOptions from "@/components/app/PickerOptions";
import { recordRecentPick, type RecentPickKind } from "@/lib/ui/category-sort";
import { setMerchantAutomapAction } from "@/app/(app)/_actions/merchant-automap";

export type MappingMethod = "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope";

/** Route + body key differ per method — the wire contracts predate this chip. */
const ENDPOINTS: Record<MappingMethod, { url: string; key: string }> = {
  zero_based:           { url: "/api/zero-based/mappings",           key: "categoryId" },
  fifty_thirty_twenty:  { url: "/api/fifty-thirty-twenty/mappings",  key: "bucket" },
  custom:               { url: "/api/custom/mappings",               key: "bucketId" },
  envelope:             { url: "/api/envelope/mappings",             key: "envelopeId" },
};

/** Recent-picks store kind per method; 50/30/20's three fixed buckets keep
 *  their canonical order with no Recent group. */
const PICKER_KIND: Record<MappingMethod, RecentPickKind | null> = {
  zero_based:          "zero-based-categories",
  fifty_thirty_twenty: null,
  custom:              "custom-buckets",
  envelope:            "envelopes",
};

const ALL_LABELS: Record<MappingMethod, string> = {
  zero_based:          "All categories",
  fifty_thirty_twenty: "All buckets",
  custom:              "All buckets",
  envelope:            "All envelopes",
};

interface Props {
  transactionId: string;
  method:        MappingMethod;
  /** Methodology-neutral method display name (tooltip copy). */
  methodLabel:   string | null;
  /** Assignable buckets (active only, A-Z from the server) — empty disables
   *  the picker. */
  options:       { id: string; name: string }[];
  /** Current assignment target id (null = unmapped / needs review). */
  currentId:     string | null;
  /** Current assignment display name (may name an archived bucket the
   *  options list no longer offers). */
  currentName:   string | null;
  /** Household-shared rows from other members render display-only. */
  readOnly?:     boolean;
  /** The transaction's ledger category — fuels the "Always put <category>
   *  in <bucket>" link offer after a manual assign. */
  categoryId?:   string | null;
  categoryName?: string | null;
  /** Existing link target for this category (no offer when it already
   *  points at the assigned bucket). */
  linkedTargetId?: string | null;
  /** Merchant name — fuels the "Never auto-categorize <merchant>" option. */
  merchant?:     string | null;
}

/** Sentinel select value for the "remove from budget" option. */
const REMOVE_VALUE = "__remove__";
/** Sentinel select value for the "never auto-categorize this merchant" option. */
const NEVER_VALUE = "__never_automap__";

export default function MethodBucketChip({ transactionId, method, methodLabel, options, currentId, currentName, readOnly, categoryId, categoryName, linkedTargetId, merchant }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  // Optimistic label so the chip updates before router.refresh() lands.
  const [optimistic, setOptimistic] = useState<{ id: string; name: string } | null>(null);
  // Optimistic "back to unmapped" after a remove (clears any current label).
  const [cleared, setCleared] = useState(false);

  const shownId   = cleared ? "" : (optimistic?.id ?? currentId ?? "");
  const shownName = cleared ? null : (optimistic?.name ?? currentName);
  const pickerKind = PICKER_KIND[method];
  // Removal only exists for envelope today (the only method with a DELETE
  // mapping route); show it only when there's an assignment to clear.
  const canRemove = method === "envelope" && shownId !== "";

  async function createLink(catId: string, catName: string, picked: { id: string; name: string }) {
    try {
      const res = await fetch("/api/method-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId: catId, targetId: picked.id }),
      });
      if (!res.ok) {
        toast.error("Could not save the link");
        return;
      }
      const body = (await res.json().catch(() => null)) as { backApplied?: number } | null;
      const filled = body?.backApplied ?? 0;
      toast.success(
        filled > 0
          ? `Linked — ${catName} now fills ${picked.name} (${filled} more this month updated)`
          : `Linked — picking ${catName} now also assigns ${picked.name}`,
      );
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    }
  }

  async function remove() {
    setSaving(true);
    setCleared(true);
    setOptimistic(null);
    try {
      const { url } = ENDPOINTS[method];
      const res = await fetch(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId }),
      });
      if (!res.ok) {
        setCleared(false);
        toast.error("Could not remove the budget assignment");
        return;
      }
      toast.success("Removed from your budget");
      router.refresh();
    } catch {
      setCleared(false);
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function neverAutoMap() {
    if (!merchant) return;
    setSaving(true);
    try {
      const result = await setMerchantAutomapAction({ merchant, abstain: true });
      if (result.ok) {
        toast.success(`Won't auto-categorize ${merchant} — you'll assign it each time`);
      } else {
        toast.error(result.error);
      }
    } finally {
      setSaving(false);
    }
  }

  async function assign(bucketId: string) {
    if (!bucketId || bucketId === shownId) return;
    const picked = options.find((o) => o.id === bucketId);
    if (!picked) return;
    setSaving(true);
    setCleared(false);
    setOptimistic(picked);
    try {
      const { url, key } = ENDPOINTS[method];
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId, [key]: bucketId }),
      });
      if (!res.ok) {
        setOptimistic(null);
        toast.error("Could not update the budget assignment");
        return;
      }
      if (pickerKind) recordRecentPick(pickerKind, bucketId);
      // Single-dropdown offer: when the row has a ledger category that isn't
      // already linked to this bucket, one tap makes the category dropdown
      // carry the assignment from now on.
      if (categoryId && categoryName && linkedTargetId !== picked.id) {
        toast.success(`Assigned to ${picked.name}`, {
          duration: 8000,
          action: {
            label: `Always put ${categoryName} in ${picked.name}`,
            onClick: () => { void createLink(categoryId, categoryName, picked); },
          },
        });
      }
      router.refresh();
    } catch {
      setOptimistic(null);
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  // Display-only: shared row, or no assignable buckets (setup incomplete).
  if (readOnly || options.length === 0) {
    if (!shownName) return null;
    return (
      <span
        className="text-xs font-medium px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-400/10 text-emerald-700 dark:text-emerald-400"
        title={methodLabel ? `${methodLabel} budget: assigned to ${shownName}` : `Assigned to ${shownName}`}
      >
        {shownName}
      </span>
    );
  }

  return (
    <span className="relative inline-flex items-center" onClick={(e) => e.stopPropagation()}>
      <span
        className={`text-xs font-medium pl-1.5 pr-4 py-0.5 rounded-md pointer-events-none ${
          shownName
            ? "bg-emerald-50 dark:bg-emerald-400/10 text-emerald-700 dark:text-emerald-400"
            : "bg-stone-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65 border border-dashed border-stone-300 dark:border-white/10"
        } ${saving ? "opacity-60" : ""}`}
      >
        {shownName ?? "Assign"}
        <span aria-hidden="true" className="absolute right-1 top-1/2 -translate-y-1/2 text-[0.6rem]">▾</span>
      </span>
      <select
        aria-label={methodLabel ? `${methodLabel} budget assignment` : "Budget assignment"}
        title={methodLabel ? `${methodLabel} budget${shownName ? `: assigned to ${shownName}` : ": not assigned yet"}` : undefined}
        value={shownId}
        disabled={saving}
        onChange={(e) => {
          if (e.target.value === REMOVE_VALUE) { void remove(); return; }
          if (e.target.value === NEVER_VALUE) { void neverAutoMap(); return; }
          void assign(e.target.value);
        }}
        className="absolute inset-0 w-full opacity-0 cursor-pointer"
      >
        <option value="" disabled>{methodLabel ? `Assign (${methodLabel})` : "Assign"}</option>
        {/* Current assignment may point at an archived bucket the options
            list no longer offers — pin it so the select shows it. */}
        {shownId !== "" && !options.some((o) => o.id === shownId) && (
          <option value={shownId}>{shownName ?? "Archived bucket"}</option>
        )}
        {pickerKind ? (
          <PickerOptions items={options} kind={pickerKind} allLabel={ALL_LABELS[method]} />
        ) : (
          options.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))
        )}
        {canRemove && <option value={REMOVE_VALUE}>Remove from budget</option>}
        {merchant && <option value={NEVER_VALUE}>Never auto-categorize {merchant}</option>}
      </select>
    </span>
  );
}

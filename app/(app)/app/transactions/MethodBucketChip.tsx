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
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

export type MappingMethod = "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope";

/** Route + body key differ per method — the wire contracts predate this chip. */
const ENDPOINTS: Record<MappingMethod, { url: string; key: string }> = {
  zero_based:           { url: "/api/zero-based/mappings",           key: "categoryId" },
  fifty_thirty_twenty:  { url: "/api/fifty-thirty-twenty/mappings",  key: "bucket" },
  custom:               { url: "/api/custom/mappings",               key: "bucketId" },
  envelope:             { url: "/api/envelope/mappings",             key: "envelopeId" },
};

interface Props {
  transactionId: string;
  method:        MappingMethod;
  /** Methodology-neutral method display name (tooltip copy). */
  methodLabel:   string | null;
  /** Assignable buckets (active only) — empty disables the picker. */
  options:       { id: string; name: string }[];
  /** Current assignment target id (null = unmapped / needs review). */
  currentId:     string | null;
  /** Current assignment display name (may name an archived bucket the
   *  options list no longer offers). */
  currentName:   string | null;
  /** Household-shared rows from other members render display-only. */
  readOnly?:     boolean;
}

export default function MethodBucketChip({ transactionId, method, methodLabel, options, currentId, currentName, readOnly }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  // Optimistic label so the chip updates before router.refresh() lands.
  const [optimistic, setOptimistic] = useState<{ id: string; name: string } | null>(null);

  const shownId   = optimistic?.id ?? currentId ?? "";
  const shownName = optimistic?.name ?? currentName;

  async function assign(bucketId: string) {
    if (!bucketId || bucketId === shownId) return;
    const picked = options.find((o) => o.id === bucketId);
    if (!picked) return;
    setSaving(true);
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
        onChange={(e) => assign(e.target.value)}
        className="absolute inset-0 w-full opacity-0 cursor-pointer"
      >
        <option value="" disabled>{methodLabel ? `Assign (${methodLabel})` : "Assign"}</option>
        {/* Current assignment may point at an archived bucket the options
            list no longer offers — pin it so the select shows it. */}
        {shownId !== "" && !options.some((o) => o.id === shownId) && (
          <option value={shownId}>{shownName ?? "Archived bucket"}</option>
        )}
        {options.map((o) => (
          <option key={o.id} value={o.id}>{o.name}</option>
        ))}
      </select>
    </span>
  );
}

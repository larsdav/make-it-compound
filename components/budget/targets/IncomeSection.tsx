"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import type { BudgetMethodWire } from "@/schemas/api/responses";
import { notifyTargetsSaved } from "./targets-refresh";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import MoneyInput from "@/components/ui/MoneyInput";

/**
 * The shared "Income" card at the top of /app/settings/budget (Gap 13) —
 * every method budgets against monthly income. Saving PATCHes
 * /api/settings/budget/income (the server recomputes method-derived values);
 * zero-based users get the "review your categories" hint, since their
 * category dollars deliberately don't move with income.
 *
 * When `incomeSource` is 'profile' the number is synced from the
 * (household-summed) take-home income on the profile — the card is
 * read-only here and links to Settings (the PATCH would 409 `income_synced`).
 */
export default function IncomeSection({
  initialIncomeCents,
  incomeSource,
  method,
}: {
  initialIncomeCents: number | null;
  incomeSource?: "profile" | "setup" | null;
  method: BudgetMethodWire;
}) {
  const router = useRouter();
  const [incomeCents, setIncomeCents] = useState(initialIncomeCents);
  const [editing, setEditing] = useState(false);
  const [draftCents, setDraftCents] = useState<number | null>(initialIncomeCents);
  const [saving, setSaving] = useState(false);
  const [showZbHint, setShowZbHint] = useState(false);

  async function handleSave() {
    const cents = draftCents;
    if (cents === null || cents <= 0) {
      toast.error("Income must be greater than $0");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/settings/budget/income", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyIncomeCents: cents }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(data?.error ?? "Couldn't save your income. Please try again.");
        return;
      }
      setIncomeCents(cents);
      setEditing(false);
      if (method === "zero_based") setShowZbHint(true);
      toast.success("Income updated");
      notifyTargetsSaved();
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  if (incomeSource === "profile") {
    return (
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Monthly income</p>
        <div className="flex items-center justify-between gap-3">
          <p className="text-lg font-bold text-brand-black dark:text-ink-50">
            {incomeCents !== null ? fmtCentsRound(incomeCents) : "Not set"}
          </p>
          <Link
            href="/app/settings"
            className="px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px] inline-flex items-center"
          >
            Update in Settings
          </Link>
        </div>
        <p className="mt-3 text-sm text-gray-500 dark:text-ink-50/70 leading-relaxed">
          Synced from the take-home income on your profile — for households, that&apos;s
          everyone&apos;s take-home combined. Change it in Settings and your budget follows
          automatically.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Monthly income</p>
      {!editing ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-lg font-bold text-brand-black dark:text-ink-50">
            {incomeCents !== null ? fmtCentsRound(incomeCents) : "Not set"}
          </p>
          <button
            type="button"
            onClick={() => {
              setDraftCents(incomeCents);
              setEditing(true);
            }}
            className="px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px]"
          >
            Edit
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-36">
            <MoneyInput
              aria-label="Monthly income"
              valueCents={draftCents}
              onChangeCents={setDraftCents}
            />
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => void handleSave()}
            loading={saving}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            disabled={saving}
            className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[40px]"
          >
            Cancel
          </button>
        </div>
      )}
      {showZbHint && (
        <Alert variant="warning" className="mt-3">
          Your income changed. Your category budgets are unchanged — review them to make sure
          every dollar is still assigned.
        </Alert>
      )}
    </div>
  );
}

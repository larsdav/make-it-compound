"use client";

import { startTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

export interface TransactionLinkView {
  id:                string;
  patternNormalized: string;
  targetKind:        "debt" | "goal" | "account";
  targetId:          string;
  applyMode:         "full" | "fixed" | "principal";
  fixedAmountCents:  number | null;
}

interface RecurringMerchant {
  merchant:     string;
  typicalCents: number;
}

function fmt(cents: number): string {
  return `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

const MODE_LABEL: Record<TransactionLinkView["applyMode"], string> = {
  full:      "full amount",
  fixed:     "fixed amount",
  principal: "principal only",
};

/**
 * Inline "auto-link a recurring payment" surface for a MANUAL debt or goal.
 * Lists existing links (with unlink) and a small create form that picks a
 * recurring merchant + apply mode. Mirrors the optimistic fetch + router
 * .refresh() pattern used elsewhere in the manager.
 *
 * Debts get the `principal` option (split interest out via APR); goals don't.
 */
export default function AutoLinkPanel({
  targetKind,
  targetId,
  targetName,
  links,
  merchants,
}: {
  targetKind: "debt" | "goal";
  targetId:   string;
  targetName: string;
  links:      TransactionLinkView[];
  merchants:  RecurringMerchant[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [merchant, setMerchant] = useState("");
  const [mode, setMode] = useState<TransactionLinkView["applyMode"]>(targetKind === "debt" ? "principal" : "full");
  const [fixedDollars, setFixedDollars] = useState("");
  const [busy, setBusy] = useState(false);

  async function createLink() {
    if (!merchant.trim()) { toast.error("Pick or type a merchant"); return; }
    let fixedAmountCents: number | null = null;
    if (mode === "fixed") {
      const d = parseFloat(fixedDollars);
      if (isNaN(d) || d <= 0) { toast.error("Enter the fixed amount"); return; }
      fixedAmountCents = Math.round(d * 100);
    }
    setBusy(true);
    try {
      const res = await fetch("/api/transaction-links", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ targetKind, targetId, merchant, applyMode: mode, fixedAmountCents }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? "Could not create link");
      }
      toast.success(`Linked ${merchant} to ${targetName}`);
      setMerchant(""); setFixedDollars("");
      startTransition(() => router.refresh());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create link");
    } finally {
      setBusy(false);
    }
  }

  async function removeLink(id: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/transaction-links/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not unlink");
      toast.success("Unlinked");
      startTransition(() => router.refresh());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not unlink");
    } finally {
      setBusy(false);
    }
  }

  const datalistId = `recurring-merchants-${targetKind}-${targetId}`;

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex min-h-[32px] items-center py-1 text-xs font-medium text-brand-green hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-green rounded"
      >
        {open ? "Hide auto-link" : `🔗 Auto-link a payment${links.length ? ` (${links.length})` : ""}`}
      </button>

      {open && (
        <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-3 bg-slate-50 dark:bg-slate-800/40">
          {links.length > 0 && (
            <ul className="space-y-1" aria-label="Current links">
              {links.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-slate-700 dark:text-slate-200 truncate">
                    <span className="font-medium">{l.patternNormalized}</span>
                    {" · "}
                    {MODE_LABEL[l.applyMode]}
                    {l.applyMode === "fixed" && l.fixedAmountCents != null ? ` (${fmt(l.fixedAmountCents)})` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeLink(l.id)}
                    disabled={busy}
                    className="shrink-0 rounded px-2 py-1 min-h-[36px] text-rose-600 hover:underline disabled:opacity-50"
                  >
                    Unlink
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-2">
            <label className="block text-xs text-slate-500 dark:text-slate-400">
              When this recurring payment posts, auto-apply it to {targetName}:
            </label>
            <input
              list={datalistId}
              value={merchant}
              onChange={(e) => setMerchant(e.target.value)}
              placeholder="Merchant (e.g. Rocket Mortgage)"
              aria-label="Merchant to link"
              className="w-full min-h-[40px] rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-green"
            />
            <datalist id={datalistId}>
              {merchants.map((m) => (
                <option key={m.merchant} value={m.merchant}>{`${m.merchant} · ${fmt(m.typicalCents)}/mo`}</option>
              ))}
            </datalist>

            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as TransactionLinkView["applyMode"])}
                aria-label="How much to apply"
                className="w-full min-h-[40px] rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-green sm:flex-1"
              >
                {targetKind === "debt" && <option value="principal">Principal only (split interest via APR)</option>}
                <option value="full">Full payment amount</option>
                <option value="fixed">Fixed amount (strip escrow)</option>
              </select>
              {mode === "fixed" && (
                <input
                  inputMode="decimal"
                  value={fixedDollars}
                  onChange={(e) => setFixedDollars(e.target.value)}
                  placeholder="$ amount"
                  aria-label="Fixed amount"
                  className="w-full min-h-[40px] rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-green sm:w-28"
                />
              )}
            </div>

            <button
              type="button"
              onClick={createLink}
              disabled={busy}
              className="w-full rounded-md bg-brand-green px-3 py-2 text-sm font-medium text-white hover:bg-brand-green/90 disabled:opacity-50 min-h-[44px]"
            >
              {busy ? "Saving…" : "Link payment"}
            </button>
            <p className="text-[11px] leading-snug text-slate-400 dark:text-slate-500">
              Applies automatically on each posted charge. Won&apos;t double-count a resync.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

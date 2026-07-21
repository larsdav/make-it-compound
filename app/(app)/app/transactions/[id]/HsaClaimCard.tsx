"use client";

/**
 * "HSA vault" card on the transaction detail page (Compound Plus) — lets a
 * settled expense be tagged as an HSA-reimbursable claim. REST-only (no
 * Server Action twin, mirroring AttachmentsCard's rationale — this is a
 * shoebox-style claim, not a transaction field):
 *   POST   /api/hsa/reimbursables       — tag this transaction
 *   DELETE /api/hsa/reimbursables/[id]  — remove a mistaken tag
 *
 * Renders nothing on base tier, or when the transaction isn't a settled
 * expense (amountCents > 0 && !pending) — you can't hold a reimbursement
 * claim against money that hasn't left the account yet, or against income.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import { logClientError } from "@/lib/log-client";
import type { HsaReimbursableRow } from "@/lib/mutations/hsa";

interface Props {
  transactionId: string;
  amountCents: number;
  pending: boolean;
  /** Compound Plus tier — the vault is entirely Plus-gated server-side too. */
  isPlus: boolean;
  /** First receipt attachment on this transaction, if any — sent as evidence
   *  (attachmentId) when tagging. */
  attachmentId: string | null;
  /** Existing claim on this transaction, server-resolved
   *  (findHsaReimbursableByTransaction) — null when untagged. */
  initialClaim: HsaReimbursableRow | null;
}

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

/** Plain-English copy for the vault's stable error codes — never surface a
 *  raw code or slug to the user. */
function errorMessageFor(code: string | undefined, fallback: string | undefined): string {
  switch (code) {
    case "already_tagged": return "This transaction is already in the HSA vault.";
    case "bad_amount":     return "The eligible amount can't exceed the transaction amount.";
    default:               return fallback ?? "Couldn't update the HSA vault. Please try again.";
  }
}

export default function HsaClaimCard({ transactionId, amountCents, pending, isPlus, attachmentId, initialClaim }: Props) {
  const router = useRouter();
  const [claim, setClaim] = useState<HsaReimbursableRow | null>(initialClaim);
  const [formOpen, setFormOpen] = useState(false);
  const [amount, setAmount] = useState((amountCents / 100).toFixed(2));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  // A settled expense only — never income, never a still-pending charge.
  const isSettledExpense = amountCents > 0 && !pending;
  if (!isPlus || !isSettledExpense) return null;

  async function handleTag() {
    const cents = Math.round(parseFloat(amount || "0") * 100);
    if (!(cents > 0)) {
      toast.error("Enter an amount greater than zero.");
      return;
    }
    if (cents > amountCents) {
      toast.error(errorMessageFor("bad_amount", undefined));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/hsa/reimbursables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId,
          attachmentId: attachmentId ?? undefined,
          amountCents: cents,
          notes: note.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
        toast.error(errorMessageFor(body?.code, body?.error));
        return;
      }
      toast.success("Added to your HSA vault");
      setFormOpen(false);
      router.refresh();
    } catch (e) {
      logClientError("transactions.hsa_tag_failed", e, { module: "transactions.detail" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    if (!claim) return;
    if (!confirm("Remove this transaction from your HSA vault?")) return;
    setRemoving(true);
    try {
      const res = await fetch(`/api/hsa/reimbursables/${claim.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
        toast.error(errorMessageFor(body?.code, body?.error));
        return;
      }
      toast.success("Removed from your HSA vault");
      setClaim(null);
      router.refresh();
    } catch (e) {
      logClientError("transactions.hsa_remove_failed", e, { module: "transactions.detail" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <Card bordered className="p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3 mb-1">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">HSA vault</h2>
        {claim && (
          <Link href="/app/hsa" className="text-xs font-medium text-brand-green dark:text-mint hover:underline">
            View vault →
          </Link>
        )}
      </div>

      {claim ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-brand-black dark:text-ink-50">
            In HSA vault — <span className="font-semibold">{fmt(claim.amount_cents)}</span>{" "}
            <span className="text-gray-500 dark:text-ink-50/65">
              · {claim.status === "reimbursed" ? "Reimbursed" : "Unreimbursed"}
            </span>
          </p>
          <Button type="button" variant="destructive" size="sm" loading={removing} onClick={handleRemove}>
            Remove
          </Button>
        </div>
      ) : formOpen ? (
        <div className="space-y-3">
          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            Tag this expense as HSA-reimbursable so it shows up in your vault as a tax-free
            withdrawal you can claim later.
          </p>
          <Input
            id="hsa-claim-amount"
            label="Eligible amount"
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={saving}
            hint={`Up to ${fmt(amountCents)} — lower it if only part of this charge was HSA-eligible.`}
          />
          <Input
            id="hsa-claim-note"
            label="Note (optional)"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={saving}
            maxLength={500}
            placeholder="e.g. Dependent's dentist visit"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              disabled={saving}
              className="px-4 py-2 text-sm text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 rounded-xl hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors"
            >
              Cancel
            </button>
            <Button type="button" variant="primary" size="sm" loading={saving} onClick={handleTag}>
              Add to vault
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            Track this expense as an HSA-reimbursable claim you can withdraw tax-free later.
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={() => setFormOpen(true)}>
            Add to HSA vault
          </Button>
        </div>
      )}
    </Card>
  );
}

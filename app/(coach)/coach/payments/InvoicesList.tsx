"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  sendCoachInvoiceAction,
  markInvoicePaidAction,
  voidCoachInvoiceAction,
} from "./payments.actions";
import { formatMoney, formatDate, InvoiceStatusBadge } from "./display";
import Card from "@/components/ui/Card";
import type { CoachInvoiceResponse } from "@/schemas/api/responses";

type ActionKind = "send" | "paid" | "void";

const SUCCESS_MESSAGE: Record<ActionKind, (isResend: boolean) => string> = {
  send: (isResend) => (isResend ? "Invoice resent" : "Invoice sent"),
  paid: () => "Marked paid",
  void: () => "Invoice voided",
};

/**
 * The coach's invoice table with inline lifecycle actions. `compact` drops the
 * client column (used inside the client-detail sidebar where the client is
 * already the page subject).
 */
export default function InvoicesList({
  initialInvoices,
  compact = false,
  emptyLabel = "No invoices yet. Bill a client to get started.",
}: {
  initialInvoices: CoachInvoiceResponse[];
  compact?: boolean;
  emptyLabel?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Inline two-step confirm for the money-terminal actions (void, mark paid) —
  // mirrors HouseholdMembersPanel's confirmLeave pattern. Keyed by
  // `${invoiceId}:${kind}` so confirming one action on a row doesn't bleed
  // into another action on the same row.
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);

  function run(kind: ActionKind, invoiceId: string, isResend = false) {
    setError(null);
    setConfirmingKey(null);
    setBusyId(invoiceId);
    startTransition(async () => {
      try {
        const action =
          kind === "send" ? sendCoachInvoiceAction
          : kind === "paid" ? markInvoicePaidAction
          : voidCoachInvoiceAction;
        const res = await action({ invoiceId });
        if (res.ok) {
          toast.success(SUCCESS_MESSAGE[kind](isResend));
          router.refresh();
        } else {
          setError(res.error);
        }
      } catch {
        setError("Couldn't reach the server. Please try again.");
      } finally {
        setBusyId(null);
      }
    });
  }

  if (initialInvoices.length === 0) {
    return <p className="text-sm text-gray-500 dark:text-ink-50/65 italic">{emptyLabel}</p>;
  }

  return (
    <>
      {error && <p role="alert" className="text-xs text-rose-600 mb-2">{error}</p>}
      <Card bordered className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase text-gray-500 dark:text-ink-50/65">
              <tr>
                {!compact && <th className="text-left px-5 py-3">Client</th>}
                <th className="text-left px-5 py-3">Amount</th>
                <th className="text-left px-5 py-3">Status</th>
                <th className="text-left px-5 py-3">Due</th>
                <th className="text-right px-5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {initialInvoices.map((inv) => {
                const isBusy = pending && busyId === inv.id;
                const canSend  = inv.status === "draft" || inv.status === "sent" || inv.status === "overdue";
                const canPay   = inv.status === "draft" || inv.status === "sent" || inv.status === "overdue";
                const canVoid  = inv.status === "draft" || inv.status === "sent" || inv.status === "overdue";
                return (
                  <tr key={inv.id} className="border-t border-stone-100 dark:border-white/8 align-top">
                    {!compact && (
                      <td className="px-5 py-4 text-brand-black dark:text-ink-50">
                        {inv.clientName ?? "Client"}
                        {inv.memo && (
                          <span className="block text-xs text-gray-400 dark:text-ink-50/50 truncate max-w-[200px]">
                            {inv.memo}
                          </span>
                        )}
                      </td>
                    )}
                    <td className="px-5 py-4 tabular-nums text-brand-black dark:text-ink-50">
                      {formatMoney(inv.amountCents, inv.currency)}
                    </td>
                    <td className="px-5 py-4"><InvoiceStatusBadge status={inv.status} /></td>
                    <td className="px-5 py-4 text-gray-500 dark:text-ink-50/65 tabular-nums">{formatDate(inv.dueAt)}</td>
                    <td className="px-5 py-4 text-right whitespace-nowrap">
                      {confirmingKey === `${inv.id}:paid` ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="text-xs text-gray-500 dark:text-ink-50/65">Mark paid?</span>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => run("paid", inv.id)}
                            className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline disabled:opacity-50"
                          >
                            {isBusy ? "Saving…" : "Yes, mark paid"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmingKey(null)}
                            className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : confirmingKey === `${inv.id}:void` ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="text-xs text-gray-500 dark:text-ink-50/65">Void this invoice?</span>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => run("void", inv.id)}
                            className="text-xs font-semibold text-rose-600 hover:underline disabled:opacity-50"
                          >
                            {isBusy ? "Voiding…" : "Yes, void"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmingKey(null)}
                            className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-3">
                          {canSend && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => run("send", inv.id, inv.status !== "draft")}
                              className="text-xs font-semibold text-brand-green hover:underline disabled:opacity-50"
                            >
                              {inv.status === "draft" ? "Send" : "Resend"}
                            </button>
                          )}
                          {canPay && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmingKey(`${inv.id}:paid`)}
                              className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline disabled:opacity-50"
                            >
                              Mark paid
                            </button>
                          )}
                          {canVoid && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmingKey(`${inv.id}:void`)}
                              className="text-xs font-semibold text-rose-600 hover:underline disabled:opacity-50"
                            >
                              Void
                            </button>
                          )}
                          {!canSend && !canPay && !canVoid && (
                            <span className="text-xs text-gray-400 dark:text-ink-50/40">—</span>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

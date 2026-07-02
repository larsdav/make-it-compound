"use client";

import { useState } from "react";
import Card from "@/components/ui/Card";
import Dialog from "@/components/ui/Dialog";
import Link from "next/link";
import IssueInvoiceForm from "@/app/(coach)/coach/payments/IssueInvoiceForm";
import { formatMoney, InvoiceStatusBadge } from "@/app/(coach)/coach/payments/display";
import type { CoachInvoiceResponse, CoachServiceResponse } from "@/schemas/api/responses";

/**
 * Client-detail sidebar card — the coach payments DIFFERENTIATOR: outstanding
 * balance + recent invoice status shown right next to the client's read-only
 * budget/spend view. Read-only for admin-bypass viewers (no billing action).
 *
 * `locked` = a real coach who isn't on the Pro plan (v1 payments gate). They see
 * any existing invoice history read-only, but the "Bill client" action is
 * replaced by an upgrade prompt, and a locked coach with NO history sees a
 * compact upsell instead of an empty card. `readOnly` alone (admin bypass) keeps
 * the old behaviour: history shown, no billing action, no upsell.
 */
export default function OutstandingInvoicesPanel({
  customerId,
  invoices,
  services,
  readOnly = false,
  locked = false,
}: {
  customerId: string;
  invoices: CoachInvoiceResponse[];
  services: CoachServiceResponse[];
  readOnly?: boolean;
  locked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const canBill = !readOnly && !locked;

  // A locked coach (not on Pro) with no invoice history sees a compact upsell
  // rather than an empty, purposeless card.
  if (locked && invoices.length === 0) {
    return (
      <Card bordered className="p-5">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Payments</h3>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed mb-3">
          Invoice your clients and track what&apos;s been paid — right here alongside
          their financial picture. Included with the Pro plan.
        </p>
        <Link
          href="/coach/settings/billing?upgrade=payments"
          className="inline-block text-xs font-semibold text-brand-green underline"
        >
          Upgrade to Pro →
        </Link>
      </Card>
    );
  }

  // "Outstanding" = sent or overdue (issued, not yet paid/void).
  const outstandingCents = invoices
    .filter((i) => i.status === "sent" || i.status === "overdue")
    .reduce((sum, i) => sum + i.amountCents, 0);
  const recent = invoices.slice(0, 4);

  return (
    <Card bordered className="p-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50">Payments</h3>
        {canBill && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-xs font-semibold text-brand-green hover:underline"
          >
            Bill client
          </button>
        )}
      </div>

      <div className="mb-4">
        <p className="text-xs text-gray-500 dark:text-ink-50/60">Outstanding</p>
        <p className="text-xl font-bold text-brand-black dark:text-ink-50 tabular-nums">
          {formatMoney(outstandingCents)}
        </p>
      </div>

      {recent.length === 0 ? (
        <p className="text-xs text-gray-500 dark:text-ink-50/60 italic">No invoices yet.</p>
      ) : (
        <ul className="space-y-2">
          {recent.map((inv) => (
            <li key={inv.id} className="flex items-center justify-between gap-2 text-sm">
              <span className="tabular-nums text-brand-black dark:text-ink-50">
                {formatMoney(inv.amountCents, inv.currency)}
              </span>
              <InvoiceStatusBadge status={inv.status} />
            </li>
          ))}
        </ul>
      )}

      <Link
        href={locked ? "/coach/settings/billing?upgrade=payments" : "/coach/payments"}
        className="mt-4 inline-block text-xs text-brand-green underline"
      >
        {locked ? "Upgrade to Pro to bill clients →" : "Manage all payments →"}
      </Link>

      {canBill && (
        <Dialog open={open} onClose={() => setOpen(false)} title="Bill this client">
          <IssueInvoiceForm
            fixedClientId={customerId}
            services={services}
            onDone={() => setOpen(false)}
          />
        </Dialog>
      )}
    </Card>
  );
}

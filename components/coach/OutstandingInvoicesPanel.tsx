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
 */
export default function OutstandingInvoicesPanel({
  customerId,
  invoices,
  services,
  readOnly = false,
}: {
  customerId: string;
  invoices: CoachInvoiceResponse[];
  services: CoachServiceResponse[];
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);

  // "Outstanding" = sent or overdue (issued, not yet paid/void).
  const outstandingCents = invoices
    .filter((i) => i.status === "sent" || i.status === "overdue")
    .reduce((sum, i) => sum + i.amountCents, 0);
  const recent = invoices.slice(0, 4);

  return (
    <Card bordered className="p-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50">Payments</h3>
        {!readOnly && (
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
        href="/coach/payments"
        className="mt-4 inline-block text-xs text-brand-green underline"
      >
        Manage all payments →
      </Link>

      {!readOnly && (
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

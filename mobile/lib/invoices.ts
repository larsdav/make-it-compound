/**
 * Pure coach-invoice presentation logic, extracted from
 * components/OutstandingInvoiceBanner.tsx / ClientInvoicesCard.tsx so it can
 * run in the node vitest env (same pattern as bottomSheetGeometry). Mirrors
 * the web's components/app/OutstandingInvoiceBanner.tsx selection math.
 */

import { formatCurrency } from "@compound/shared";
import type { CoachInvoice } from "@compound/shared";

/** An invoice the client still owes — `overdue` is derived server-side at
 *  read time from `dueAt`, so these two statuses are the whole set. */
export function isPayableInvoice(inv: Pick<CoachInvoice, "status">): boolean {
  return inv.status === "sent" || inv.status === "overdue";
}

export interface OutstandingInvoiceSummary {
  outstanding: CoachInvoice[];
  anyOverdue: boolean;
  /** Display name for the banner copy; "your coach" when unknown. */
  coachName: string;
  /** The one outstanding invoice, when there is exactly one. */
  single: CoachInvoice | null;
  /** Coach's external pay link — set ONLY for a single outstanding invoice
   *  that carries one (multiple bills route to the list screen instead). */
  payLinkUrl: string | null;
  /** Outstanding total, formatted per currency ("$150.00 + €40.00"). */
  totalLabel: string;
}

/** Null when nothing is outstanding — the banner renders nothing. */
export function summarizeOutstandingInvoices(
  invoices: CoachInvoice[],
): OutstandingInvoiceSummary | null {
  const outstanding = invoices.filter(isPayableInvoice);
  if (outstanding.length === 0) return null;

  const single = outstanding.length === 1 ? outstanding[0]! : null;

  const totalByCurrency = new Map<string, number>();
  for (const inv of outstanding) {
    totalByCurrency.set(inv.currency, (totalByCurrency.get(inv.currency) ?? 0) + inv.amountCents);
  }
  const totalLabel = Array.from(totalByCurrency.entries())
    .map(([currency, cents]) => formatCurrency(cents, { currency }))
    .join(" + ");

  return {
    outstanding,
    anyOverdue: outstanding.some((i) => i.status === "overdue"),
    coachName: single?.coachName ?? outstanding[0]?.coachName ?? "your coach",
    single,
    payLinkUrl: single?.payLinkUrl ?? null,
    totalLabel,
  };
}

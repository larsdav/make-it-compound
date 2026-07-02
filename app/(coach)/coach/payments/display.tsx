import type { CoachInvoiceResponse } from "@/schemas/api/responses";
import { formatCurrency } from "@/packages/shared/utils/currency";

/** Format integer cents in the given currency (defaults USD) — thin wrapper
 *  over the shared cross-platform helper (packages/shared/utils/currency),
 *  which already degrades gracefully on a malformed currency code. */
export function formatMoney(cents: number, currency = "USD"): string {
  return formatCurrency(cents, { currency });
}

export function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

type Status = CoachInvoiceResponse["status"];

const STATUS_CONFIG: Record<Status, { label: string; cls: string }> = {
  draft:    { label: "Draft",    cls: "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80" },
  sent:     { label: "Sent",     cls: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" },
  paid:     { label: "Paid",     cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  overdue:  { label: "Overdue",  cls: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  void:     { label: "Void",     cls: "bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50/60 line-through" },
  refunded: { label: "Refunded", cls: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
};

export function InvoiceStatusBadge({ status }: { status: Status }) {
  const { label, cls } = STATUS_CONFIG[status];
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${cls}`}>
      {label}
    </span>
  );
}

const SERVICE_KIND_LABEL: Record<"one_off" | "package" | "recurring", string> = {
  one_off:   "One-off",
  package:   "Package",
  recurring: "Retainer",
};

export function serviceKindLabel(kind: "one_off" | "package" | "recurring", interval?: string | null): string {
  if (kind === "recurring") return interval === "year" ? "Yearly retainer" : "Monthly retainer";
  return SERVICE_KIND_LABEL[kind];
}

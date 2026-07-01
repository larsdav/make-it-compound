import Card from "@/components/ui/Card";
import type { CoachInvoiceResponse } from "@/schemas/api/responses";

/** Format integer cents (defaults USD). */
function formatMoney(cents: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const STATUS: Record<CoachInvoiceResponse["status"], { label: string; cls: string }> = {
  draft:    { label: "Draft",    cls: "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80" },
  sent:     { label: "Due",      cls: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" },
  paid:     { label: "Paid",     cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  overdue:  { label: "Overdue",  cls: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  void:     { label: "Void",     cls: "bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50/60 line-through" },
  refunded: { label: "Refunded", cls: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
};

/**
 * Read-only view of the client's coach-issued invoices, folded into the billing
 * settings screen (v1 has no dedicated invoices nav item — design decision 5).
 * The pay action links OUT to the coach's own payment link (Compound never
 * processes the money); a "sent"/"overdue" invoice shows a Pay button.
 */
export default function ClientInvoicesCard({ invoices }: { invoices: CoachInvoiceResponse[] }) {
  if (invoices.length === 0) return null;

  return (
    <Card bordered className="p-6">
      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Coach Invoices</h2>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
        Bills from your coach. Payment is collected by your coach directly — use the
        Pay link on each invoice. Once you&apos;ve paid, your coach marks it paid here.
      </p>
      <ul className="divide-y divide-stone-100 dark:divide-white/8">
        {invoices.map((inv) => {
          const s = STATUS[inv.status];
          const payable = inv.status === "sent" || inv.status === "overdue";
          return (
            <li key={inv.id} className="py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-brand-black dark:text-ink-50 tabular-nums">
                  {formatMoney(inv.amountCents, inv.currency)}
                  <span className="text-xs font-normal text-gray-500 dark:text-ink-50/60 ml-2">
                    from {inv.coachName ?? "your coach"}
                  </span>
                </p>
                {inv.memo && (
                  <p className="text-xs text-gray-500 dark:text-ink-50/60 truncate max-w-xs">{inv.memo}</p>
                )}
                {inv.dueAt && payable && (
                  <p className="text-xs text-gray-400 dark:text-ink-50/50">Due {formatDate(inv.dueAt)}</p>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${s.cls}`}>
                  {s.label}
                </span>
                {payable && inv.payLinkUrl && (
                  <a
                    href={inv.payLinkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-semibold text-white bg-brand-green dark:bg-pine-deep px-3 py-1.5 rounded-lg hover:bg-brand-green/90 transition-colors"
                  >
                    Pay →
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

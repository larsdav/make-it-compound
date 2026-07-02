import Link from "next/link";
import type { CoachInvoiceResponse } from "@/schemas/api/responses";
import { formatCurrency } from "@/packages/shared/utils/currency";

/**
 * Prominent, top-of-dashboard prompt when a client has one or more OUTSTANDING
 * coach invoices (status sent/overdue). This is the discoverability surface: the
 * in-app notification + email both point at /app/settings/billing, which a
 * client may never open — so an unpaid bill also lands here, on the first screen.
 *
 * NOT dismissible by design (unlike the win/milestone banners): an unpaid bill
 * shouldn't be hideable. It auto-disappears the moment nothing is outstanding
 * (the coach marks it paid, or voids it) because the dashboard only renders it
 * when `invoices` contains a payable row.
 *
 * v1 track-only: the CTA links OUT to the coach's own payment link when there's
 * a single invoice with one; otherwise it routes to the billing screen where the
 * full ClientInvoicesCard lists every bill with its own Pay link.
 */
export function OutstandingInvoiceBanner({ invoices }: { invoices: CoachInvoiceResponse[] }) {
  const outstanding = invoices.filter((i) => i.status === "sent" || i.status === "overdue");
  if (outstanding.length === 0) return null;

  const totalByCurrency = new Map<string, number>();
  for (const inv of outstanding) {
    totalByCurrency.set(inv.currency, (totalByCurrency.get(inv.currency) ?? 0) + inv.amountCents);
  }
  const totalLabel = Array.from(totalByCurrency.entries())
    .map(([currency, cents]) => formatCurrency(cents, { currency }))
    .join(" + ");

  const anyOverdue = outstanding.some((i) => i.status === "overdue");
  const single = outstanding.length === 1 ? outstanding[0]! : null;
  const coachName = single?.coachName ?? outstanding[0]?.coachName ?? "your coach";

  // A single invoice with a pay link → deep-link straight to the coach's link;
  // otherwise send them to the billing screen that lists them all.
  const payHref = single?.payLinkUrl ?? null;

  const tone = anyOverdue
    ? "border-rose-200 dark:border-rose-400/30 bg-rose-50 dark:bg-ink-800"
    : "border-brand-green/20 dark:border-emerald-400/30 bg-brand-green-light dark:bg-ink-800";

  return (
    <div className={`rounded-2xl border p-5 ${tone}`} role="region" aria-label="Coach invoice">
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex items-start gap-3 flex-1 min-w-0">
          <span className="text-2xl shrink-0" aria-hidden="true">🧾</span>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-brand-black dark:text-ink-50">
              {anyOverdue ? "You have an overdue invoice" : "You have an invoice to pay"}
            </h2>
            <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed mt-0.5">
              {outstanding.length === 1 ? (
                <>
                  {formatCurrency(outstanding[0]!.amountCents, { currency: outstanding[0]!.currency })} from{" "}
                  <strong className="font-semibold text-brand-black dark:text-ink-50">{coachName}</strong>
                  {single?.memo ? ` — ${single.memo}` : ""}. You pay your coach directly.
                </>
              ) : (
                <>
                  {outstanding.length} invoices totalling{" "}
                  <strong className="font-semibold text-brand-black dark:text-ink-50">{totalLabel}</strong>{" "}
                  from your coach. You pay your coach directly.
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {payHref ? (
            <a
              href={payHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center px-4 py-2 min-h-11 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/90 transition-colors"
            >
              Pay now →
            </a>
          ) : null}
          <Link
            href="/app/settings/billing"
            className={`inline-flex items-center justify-center px-4 py-2 min-h-11 rounded-lg text-sm font-semibold transition-colors ${
              payHref
                ? "text-brand-green dark:text-emerald-300 hover:underline"
                : "bg-brand-green dark:bg-pine-deep text-white hover:bg-brand-green/90"
            }`}
          >
            {payHref ? "View" : "View invoice"}
          </Link>
        </div>
      </div>
    </div>
  );
}

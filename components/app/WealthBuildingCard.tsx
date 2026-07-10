import type { WealthBuildingTotals } from "@/lib/wealth-building";
import Card from "@/components/ui/Card";

interface Props {
  totals:     WealthBuildingTotals;
  /** Window the totals cover, for the subtitle (e.g. 1 = "this month"). */
  monthsBack: number;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/**
 * "You moved $X toward your future" — the wealth-building rollup.
 *
 * Server-rendered, display-only (no mutation). Sums the household's
 * saving + investing transfers over the window via `getWealthBuildingTotals`,
 * which reads `categories.flow_role` (a reporting tag) — independent of the
 * savings-rate math, so the same dollars correctly read as "saved" here and
 * "not spent" there. Auto-hides when nothing was set aside, so users who have
 * never tagged a wealth-building category never see an empty card.
 */
export default function WealthBuildingCard({ totals, monthsBack }: Props) {
  if (totals.totalCents <= 0) return null;

  const windowLabel = monthsBack <= 1 ? "This Month" : `Over the Last ${monthsBack} Months`;
  const hasSplit = totals.savingCents > 0 && totals.investingCents > 0;

  return (
    <Card
      surface={false}
      shadow={false}
      role="region"
      aria-labelledby="wealth-building-heading"
      className="border border-success/20 dark:border-success/30 bg-success-soft dark:bg-success/10 p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p
            id="wealth-building-heading"
            className="text-sm font-medium text-success dark:text-mint"
          >
            Toward Your Future {windowLabel}
          </p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-brand-black dark:text-ink-50">
            {fmt(totals.totalCents)}
          </p>
        </div>
        <span aria-hidden className="text-2xl">📈</span>
      </div>

      {hasSplit && (
        <dl className="mt-4 flex gap-6 text-sm">
          <div>
            <dt className="text-success/80 dark:text-mint/80">Saved</dt>
            <dd className="font-semibold tabular-nums text-brand-black dark:text-ink-50">
              {fmt(totals.savingCents)}
            </dd>
          </div>
          <div>
            <dt className="text-success/80 dark:text-mint/80">Invested</dt>
            <dd className="font-semibold tabular-nums text-brand-black dark:text-ink-50">
              {fmt(totals.investingCents)}
            </dd>
          </div>
        </dl>
      )}
    </Card>
  );
}

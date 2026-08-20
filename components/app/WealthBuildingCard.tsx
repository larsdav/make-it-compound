import Link from "next/link";
import type { WealthBuildingTotals, WealthPretaxContribution } from "@/lib/wealth-building";
import Card from "@/components/ui/Card";

interface Props {
  totals:     WealthBuildingTotals;
  /** Window the totals cover, for the subtitle (e.g. 1 = "this month"). */
  monthsBack: number;
  /** Declared 401(k)/match/HSA, prorated onto the same window as `totals`
   *  (`proratePretaxForWindow`). Omitted/null when the household has declared
   *  no pre-tax buckets — the card then renders exactly as it did before. */
  pretax?:    WealthPretaxContribution | null;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/**
 * "You moved $X toward your future" — the wealth-building rollup.
 *
 * Server-rendered, display-only (no mutation). Two sources, one number:
 *
 *   1. OBSERVED transfers — the household's saving + investing `flow_role`
 *      contributions over the window via `getWealthBuildingTotals`, which reads
 *      a reporting tag independent of the savings-rate math, so the same dollars
 *      correctly read as "saved" here and "not spent" there.
 *   2. DECLARED pre-tax — 401(k)/match/HSA, which never land in a bank account
 *      and so can never appear in (1). Prorated onto the same window before
 *      being added; see `proratePretaxForWindow` for why that matters.
 *
 * Both are needed for the total to mean anything: a household saving entirely
 * through payroll deferral has no transfers to observe, and a household saving
 * entirely by transfer has no deferral — either one alone silently reports a
 * fraction of what the user is actually putting away.
 *
 * The employer match is listed on its own row rather than merged into "401(k) &
 * HSA": it counts toward the future (and toward the savings rate) but it is not
 * the user's own discipline, and a card that quietly inflates their number with
 * someone else's money teaches the wrong lesson.
 *
 * Auto-hides when nothing was set aside from EITHER source, so users who have
 * never tagged a wealth-building category and declared no paycheck buckets
 * never see an empty card.
 */
export default function WealthBuildingCard({ totals, monthsBack, pretax }: Props) {
  const pretaxCents = pretax?.totalCents ?? 0;
  const combinedCents = totals.totalCents + pretaxCents;
  if (combinedCents <= 0) return null;

  const windowLabel = monthsBack <= 1 ? "This Month" : `Over the Last ${monthsBack} Months`;

  const rows: Array<{ label: string; cents: number; badge?: string }> = [];
  if (totals.savingCents > 0)    rows.push({ label: "Saved",         cents: totals.savingCents });
  if (totals.investingCents > 0) rows.push({ label: "Invested",      cents: totals.investingCents });
  if (pretax && pretax.ownCents > 0)   rows.push({ label: "401(k) & HSA",   cents: pretax.ownCents });
  if (pretax && pretax.matchCents > 0) rows.push({ label: "Employer match", cents: pretax.matchCents, badge: "free" });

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
            {fmt(combinedCents)}
          </p>
          {pretaxCents > 0 && totals.totalCents > 0 && (
            <p className="mt-0.5 text-xs text-success/80 dark:text-mint/80 tabular-nums">
              {fmt(totals.totalCents)} moved · {fmt(pretaxCents)} before payday
            </p>
          )}
        </div>
        <span aria-hidden className="text-2xl">📈</span>
      </div>

      {rows.length > 1 && (
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
          {rows.map((r) => (
            <div key={r.label}>
              <dt className="flex items-center gap-1.5 text-success/80 dark:text-mint/80">
                <span className="truncate">{r.label}</span>
                {r.badge && (
                  <span className="shrink-0 rounded-full bg-gold/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-gold-deep dark:text-gold-light">
                    {r.badge}
                  </span>
                )}
              </dt>
              <dd className="font-semibold tabular-nums text-brand-black dark:text-ink-50">
                {fmt(r.cents)}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {pretaxCents > 0 && (
        <p className="mt-4 text-xs text-success/70 dark:text-mint/70">
          401(k), match and HSA are estimated from the monthly amounts in your{" "}
          <Link href="/app/settings/account" className="underline underline-offset-2 hover:text-success dark:hover:text-mint">
            paycheck settings
          </Link>
          , scaled to {monthsBack <= 1 ? "the days so far this month" : "this window"}.
        </p>
      )}
    </Card>
  );
}

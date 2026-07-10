import type { Metadata } from "next";
import Link from "next/link";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { computeAnnualWrapped, currentWrappedYear, MIN_WRAPPED_MONTHS } from "@/lib/reports/annual";
import { getActiveWrappedShare } from "@/lib/mutations";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Card from "@/components/ui/Card";
import ShareCardActions from "./ShareCardActions";
import WrappedShareLink from "./WrappedShareLink";

export const metadata: Metadata = {
  title: "Compound Wrapped",
  robots: { index: false, follow: false },
};

function usd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

/**
 * /app/wrapped — the year-in-review story page (growth WS-14). Household-
 * scoped stats from lib/reports/annual.ts; the late-December cron points
 * here. Renders the PREVIOUS year through January (your "2026 Wrapped"
 * shouldn't vanish at midnight on New Year's), the current year otherwise.
 */
export default async function WrappedPage() {
  const user = await requireRequestUser();
  const env  = await getEnvAsync();

  const year = currentWrappedYear();
  const w = await computeAnnualWrapped(env, user.id, year);

  if (w.monthsActive < MIN_WRAPPED_MONTHS) {
    return (
      <PageShell width="standard" className="space-y-6">
        <PageHeader eyebrow="Wrapped" title="Compound Wrapped" />
        <Card bordered className="p-8 text-center">
          <p className="font-semibold text-brand-black dark:text-ink-50 mb-2">
            Your {year} story is still being written
          </p>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
            Wrapped unlocks after about {MIN_WRAPPED_MONTHS} months of activity — keep
            budgeting and it&apos;ll be waiting for you in December.
          </p>
          <Link href="/app" className="inline-block mt-4 text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors">
            Back to dashboard →
          </Link>
        </Card>
      </PageShell>
    );
  }

  const tiles: Array<{ label: string; value: string; sub?: string }> = [
    { label: "Months on budget", value: String(w.monthsActive), sub: `${w.transactionCount.toLocaleString("en-US")} transactions tracked` },
  ];
  if (w.savingsRatePct !== null) {
    tiles.push({ label: "Savings rate", value: `${w.savingsRatePct}%`, sub: "of tracked income kept" });
  }
  if (w.debtPaidCents > 0) {
    tiles.push({ label: "Debt paid down", value: usd(w.debtPaidCents), sub: "every payment counted" });
  }
  if (w.goalsCompletedCount > 0) {
    tiles.push({ label: "Goals completed", value: String(w.goalsCompletedCount), sub: "set on purpose, hit on purpose" });
  }
  if (w.netWorthDeltaCents !== null) {
    tiles.push({
      label: "Net worth change",
      value: `${w.netWorthDeltaCents >= 0 ? "+" : "−"}${usd(Math.abs(w.netWorthDeltaCents))}`,
      sub: w.netWorthDeltaCents >= 0 ? "moving the right direction" : "tracked honestly — that's the first step",
    });
  }
  if (w.topCategory) {
    tiles.push({ label: "Biggest category", value: w.topCategory.name, sub: usd(w.topCategory.cents) + " for the year" });
  }
  if (w.winsCelebrated > 0) {
    tiles.push({ label: "Wins celebrated", value: String(w.winsCelebrated), sub: "Friday win emails earned" });
  }

  const activeShare = await getActiveWrappedShare(env, user.id, year);

  return (
    <PageShell width="standard" className="space-y-6">
      {/* Hero — deliberate decorative brand gradient (allowed on both themes),
          intentionally standing in for the usual PageHeader here. */}
      <div className="rounded-3xl bg-gradient-deep-evergreen p-8 lg:p-10 text-white">
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-gold mb-2">
          Compound Wrapped
        </p>
        <h1 className="text-3xl lg:text-4xl font-bold leading-tight">
          Your {year}, Compounded
        </h1>
        <p className="mt-3 text-white/75 leading-relaxed">
          {w.monthsActive} months of showing up for your money. Here&apos;s what all
          those small, unglamorous decisions added up to.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {tiles.map((t) => (
          <Card key={t.label} bordered className="p-6">
            <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">
              {t.label}
            </p>
            <p className="text-2xl font-bold text-brand-black dark:text-ink-50 leading-snug">
              {t.value}
            </p>
            {t.sub && (
              <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-1">{t.sub}</p>
            )}
          </Card>
        ))}
      </div>

      <Card bordered className="p-6 space-y-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">
          Share it (without oversharing)
        </h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Your card shows milestones — never balances — unless you choose otherwise.
        </p>
        <ShareCardActions year={year} />
      </Card>

      <Card bordered className="p-6 space-y-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">
          Or share a public link
        </h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Create a link anyone can open — a milestones-only page frozen the
          moment you share it. You can turn it off any time.
        </p>
        <WrappedShareLink year={year} initialShareUrl={activeShare?.url ?? null} />
      </Card>

      <p className="text-xs text-gray-400 dark:text-ink-50/40 leading-relaxed">
        Numbers are household-scoped and use the same transfer-and-reward exclusions
        as your reports. Savings rate here is tracked income vs tracked spending for
        the calendar year.
      </p>
    </PageShell>
  );
}

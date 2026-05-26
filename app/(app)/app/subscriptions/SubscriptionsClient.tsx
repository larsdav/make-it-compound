"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setRecurringOverride, clearRecurringOverride, setRecurringFrequency } from "@/app/(app)/actions";

interface PriceChange {
  prevCents:   number;
  newCents:    number;
  deltaCents:  number;
  pctUp:       number;
}

interface Subscription {
  merchant:         string;
  icon:             string;
  color:            string;
  category:         string;
  avgCents:         number;
  monthlyFrequency: number;
  lastDate:         string;
  seenThisMonth:    boolean;
  frequencyMonths:  number;        // 0 when frequencyDays is set
  frequencyDays:    number | null; // 7=weekly, 14=biweekly, etc
  stale:            boolean;
  priceChange:      PriceChange | null;
}

/**
 * Each option encodes either a months- or days-based cadence in a single
 * string value so the <select> stays simple. `selected:1` is the "Monthly"
 * default — fires `setRecurringFrequency(merchant, null)` to clear the
 * override entirely.
 */
type FreqOption =
  | { value: string; label: string; clear: true }
  | { value: string; label: string; days: number }
  | { value: string; label: string; months: number };

const FREQUENCY_OPTIONS: FreqOption[] = [
  { value: "d:7",   label: "Weekly",            days: 7 },
  { value: "d:14",  label: "Biweekly",          days: 14 },
  { value: "m:1",   label: "Monthly",           clear: true },
  { value: "m:2",   label: "Every 2 months",    months: 2 },
  { value: "m:3",   label: "Quarterly",         months: 3 },
  { value: "m:4",   label: "Every 4 months",    months: 4 },
  { value: "m:6",   label: "Every 6 months",    months: 6 },
  { value: "m:12",  label: "Annual",            months: 12 },
];

function freqValueFor(sub: Subscription): string {
  if (sub.frequencyDays) return `d:${sub.frequencyDays}`;
  return `m:${sub.frequencyMonths || 1}`;
}

function freqLabelFor(sub: Subscription): string {
  if (sub.frequencyDays === 7)  return "Weekly";
  if (sub.frequencyDays === 14) return "Biweekly";
  if (sub.frequencyDays)        return `Every ${sub.frequencyDays}d`;
  if (sub.frequencyMonths === 3)  return "Quarterly";
  if (sub.frequencyMonths === 6)  return "Every 6mo";
  if (sub.frequencyMonths === 12) return "Annual";
  if (sub.frequencyMonths > 1)    return `Every ${sub.frequencyMonths}mo`;
  return "Monthly";
}

/** Days in a calendar month — keep in sync with subscriptions/page.tsx. */
const DAYS_PER_MONTH = 30.4375;

/** Monthly-equivalent cents — mirrors the server helper. */
function monthlyEquivalent(sub: Subscription): number {
  if (sub.frequencyDays && sub.frequencyDays > 0) {
    return Math.round(sub.avgCents * (DAYS_PER_MONTH / sub.frequencyDays));
  }
  const months = sub.frequencyMonths > 0 ? sub.frequencyMonths : 1;
  return Math.round(sub.avgCents / months);
}

interface Candidate {
  merchant:  string;
  icon:      string;
  color:     string;
  lastCents: number;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function SubscriptionsClient({
  subscriptions, totalMonthly, candidates, excludedMerchants, forceIncludedMerchants,
}: {
  subscriptions:           Subscription[];
  totalMonthly:            number;
  candidates:              Candidate[];
  excludedMerchants:       string[];
  forceIncludedMerchants:  string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyMerchant, setBusyMerchant] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerFilter, setPickerFilter] = useState("");

  const forceIncludedSet = useMemo(() => new Set(forceIncludedMerchants), [forceIncludedMerchants]);

  const filteredCandidates = useMemo(() => {
    const q = pickerFilter.trim().toLowerCase();
    if (!q) return candidates.slice(0, 30);
    return candidates.filter((c) => c.merchant.toLowerCase().includes(q)).slice(0, 30);
  }, [pickerFilter, candidates]);

  function runOverride(merchant: string, fn: () => Promise<{ error?: string }>, successMsg: string) {
    setBusyMerchant(merchant);
    startTransition(async () => {
      const res = await fn();
      setBusyMerchant(null);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      toast.success(successMsg);
      router.refresh();
    });
  }

  function exclude(merchant: string) {
    runOverride(merchant, () => setRecurringOverride(merchant, "exclude"), `${merchant} removed`);
  }
  function forceInclude(merchant: string) {
    runOverride(merchant, () => setRecurringOverride(merchant, "force_include"), `${merchant} added as subscription`);
    setPickerOpen(false);
    setPickerFilter("");
  }
  function clearOverride(merchant: string) {
    runOverride(merchant, () => clearRecurringOverride(merchant), `${merchant} restored to auto detection`);
  }
  function changeFrequency(merchant: string, optionValue: string) {
    const opt = FREQUENCY_OPTIONS.find((o) => o.value === optionValue);
    if (!opt) return;
    const payload =
      "clear" in opt    ? null
      : "days" in opt   ? { days: opt.days }
      :                   { months: opt.months };
    runOverride(
      merchant,
      () => setRecurringFrequency(merchant, payload),
      `${merchant} set to ${opt.label.toLowerCase()}`,
    );
  }

  if (subscriptions.length === 0 && excludedMerchants.length === 0 && candidates.length === 0) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-8 text-center">
        <div className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-4 text-2xl" aria-hidden="true">🔁</div>
        <p className="text-base font-semibold text-brand-black dark:text-white mb-1">Nothing to show yet</p>
        <p className="text-sm text-slate-500 dark:text-slate-400 mb-4 max-w-md mx-auto leading-relaxed">
          Compound looks for charges that repeat — monthly streaming, quarterly insurance,
          annual domains — and groups them here. It needs at least 3 months of transaction
          history to spot a pattern.
        </p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mb-4 max-w-md mx-auto">
          Connect a bank account to start your history, or wait a few weeks if you just
          connected — subscriptions will appear here as soon as a rhythm emerges.
        </p>
        <Link
          href="/app/accounts"
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-emerald-800 transition-colors"
        >
          Connect an account →
        </Link>
      </div>
    );
  }

  // Roll up actionable items so the page leads with money-saving moments
  // before the full list. Stale = likely cancelled, priceChange = went up.
  const staleSubs       = subscriptions.filter((s) => s.stale);
  const priceUpSubs     = subscriptions.filter((s) => s.priceChange && !s.stale);
  const staleMonthlyOpp = staleSubs.reduce(
    (s, sub) => s + monthlyEquivalent(sub),
    0,
  );
  const priceUpDelta = priceUpSubs.reduce(
    (s, sub) => s + (sub.priceChange?.deltaCents ?? 0),
    0,
  );

  return (
    <>
      {/* Summary */}
      {subscriptions.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {[
            { label: "Subscriptions found", value: subscriptions.length.toString() },
            { label: "Est. monthly total",  value: fmt(totalMonthly) },
            { label: "Est. annual total",   value: fmt(totalMonthly * 12) },
          ].map(({ label, value }) => (
            <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-5 py-4">
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">{label}</p>
              <p className="text-xl font-bold text-brand-black dark:text-white">{value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Action items: price hikes + likely-cancelled subs the user can
          confirm. Surfaces "found money" moments at the top so reviewing
          subs always pays off. */}
      {(priceUpSubs.length > 0 || staleSubs.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {priceUpSubs.length > 0 && (
            <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-2xl p-4">
              <p className="text-xs font-bold uppercase tracking-widest text-rose-600 dark:text-rose-400 mb-1">▲ Price hikes detected</p>
              <p className="text-sm font-semibold text-brand-black dark:text-white">
                {priceUpSubs.length} subscription{priceUpSubs.length === 1 ? "" : "s"} went up — {fmt(priceUpDelta)}/mo more
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Scroll down to review and decide what to keep.
              </p>
            </div>
          )}
          {staleSubs.length > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl p-4">
              <p className="text-xs font-bold uppercase tracking-widest text-amber-700 dark:text-amber-400 mb-1">💸 Possibly cancelled</p>
              <p className="text-sm font-semibold text-brand-black dark:text-white">
                {staleSubs.length} subscription{staleSubs.length === 1 ? "" : "s"} haven&apos;t charged recently — {fmt(staleMonthlyOpp)}/mo
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                If you actually cancelled these, remove them to clean up the list.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Subscription list */}
      {subscriptions.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
          <div className="divide-y divide-stone-100 dark:divide-gray-800">
            {subscriptions.map(sub => {
              const isManual = forceIncludedSet.has(sub.merchant);
              const isBusy = busyMerchant === sub.merchant && pending;
              return (
                <div key={sub.merchant} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 sm:px-6 py-4">
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center text-lg shrink-0"
                    style={{ backgroundColor: `${sub.color}18` }}
                  >
                    {sub.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className={`text-sm font-semibold ${sub.stale ? "text-slate-400 dark:text-slate-500 line-through decoration-1" : "text-brand-black dark:text-white"}`}>{sub.merchant}</p>
                      {sub.stale && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-amber-50 dark:bg-amber-900/30 px-2 py-0.5 rounded-full" title="No charge in 1.5x the expected gap — likely cancelled">Possibly cancelled</span>
                      )}
                      {!sub.stale && !sub.seenThisMonth && sub.frequencyMonths === 1 && !sub.frequencyDays && (
                        <span className="text-xs font-medium text-amber-600 bg-amber-50 dark:bg-amber-900/30 px-2 py-0.5 rounded-full">Due this month</span>
                      )}
                      {isManual && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-stone-100 dark:bg-gray-800 px-2 py-0.5 rounded-full">Added by you</span>
                      )}
                      {(sub.frequencyMonths > 1 || sub.frequencyDays) && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-stone-100 dark:bg-gray-800 px-2 py-0.5 rounded-full">
                          {freqLabelFor(sub)}
                        </span>
                      )}
                      {sub.priceChange && !sub.stale && (
                        <span
                          className="text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 px-2 py-0.5 rounded-full"
                          title={`Was ${fmt(sub.priceChange.prevCents)} → now ${fmt(sub.priceChange.newCents)} (+${Math.round(sub.priceChange.pctUp * 100)}%)`}
                        >
                          ▲ Price up {fmt(sub.priceChange.deltaCents)}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {sub.category} · Last charged {new Date(sub.lastDate + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`text-sm font-bold ${sub.stale ? "text-slate-400 dark:text-slate-500" : "text-brand-black dark:text-white"}`}>
                      {fmt(monthlyEquivalent(sub))}
                      <span className="text-xs font-normal text-slate-400">/mo</span>
                    </p>
                    {/* For non-monthly cadences show BOTH the per-charge
                        amount and the annualized total so the user can
                        compare apples-to-apples with monthly subs. */}
                    {sub.frequencyDays ? (
                      <p className="text-xs text-slate-400">
                        {fmt(sub.avgCents)} every {sub.frequencyDays === 7 ? "week" : sub.frequencyDays === 14 ? "2 weeks" : `${sub.frequencyDays} days`}
                        <span className="mx-1">·</span>
                        {fmt(monthlyEquivalent(sub) * 12)}/yr
                      </p>
                    ) : sub.frequencyMonths > 1 ? (
                      <p className="text-xs text-slate-400">
                        {fmt(sub.avgCents)} every {sub.frequencyMonths}mo
                        <span className="mx-1">·</span>
                        {fmt(Math.round(sub.avgCents * (12 / sub.frequencyMonths)))}/yr
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400">{fmt(sub.avgCents * 12)}/yr</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 w-full sm:w-auto justify-end shrink-0">
                    <select
                      value={freqValueFor(sub)}
                      onChange={(e) => changeFrequency(sub.merchant, e.target.value)}
                      disabled={isBusy}
                      className="text-xs px-2 py-1 border border-stone-200 dark:border-gray-700 rounded-md bg-white dark:bg-gray-900 text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-30"
                      aria-label={`Billing frequency for ${sub.merchant}`}
                      title="Billing frequency"
                    >
                      {FREQUENCY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                    <button
                      onClick={() => isManual ? clearOverride(sub.merchant) : exclude(sub.merchant)}
                      disabled={isBusy}
                      className="text-xs font-medium text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 px-2 py-1 rounded-lg hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors disabled:opacity-30"
                      title={isManual ? "Undo — let auto detection handle this merchant" : "Hide — this is not a subscription"}
                    >
                      {isBusy ? "…" : isManual ? "Undo" : "Not a sub"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Mark merchant as subscription */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-stone-100 dark:border-gray-800 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-white">Missing a subscription?</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Add a merchant we didn&apos;t catch. Future charges will be tracked automatically.</p>
          </div>
          <button
            onClick={() => setPickerOpen((o) => !o)}
            className="shrink-0 px-3 py-1.5 text-xs font-semibold text-brand-green bg-brand-green/10 hover:bg-brand-green/20 rounded-lg transition-colors"
          >
            {pickerOpen ? "Cancel" : "+ Add"}
          </button>
        </div>
        {pickerOpen && (
          <div className="p-4 space-y-3">
            <input
              type="text"
              value={pickerFilter}
              onChange={(e) => setPickerFilter(e.target.value)}
              placeholder="Search merchants from your transactions…"
              className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
              autoFocus
            />
            {filteredCandidates.length === 0 ? (
              <p className="text-xs text-slate-400 px-1">No matching merchants in your recent transactions.</p>
            ) : (
              <ul className="max-h-72 overflow-y-auto divide-y divide-stone-100 dark:divide-gray-800 -mx-1">
                {filteredCandidates.map((c) => (
                  <li key={c.merchant} className="flex items-center gap-3 px-1 py-2">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0"
                      style={{ backgroundColor: `${c.color}18` }}
                    >
                      {c.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-brand-black dark:text-white truncate">{c.merchant}</p>
                      <p className="text-xs text-slate-400">Last charge {fmt(c.lastCents)}</p>
                    </div>
                    <button
                      onClick={() => forceInclude(c.merchant)}
                      disabled={pending}
                      className="text-xs font-semibold text-brand-green hover:text-brand-gold px-2 py-1 rounded-md disabled:opacity-50"
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Excluded list */}
      {excludedMerchants.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-4 sm:px-6 py-3 border-b border-stone-100 dark:border-gray-800">
            <p className="text-sm font-semibold text-brand-black dark:text-white">Hidden from this list</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Merchants you&apos;ve marked as &ldquo;not a subscription.&rdquo;</p>
          </div>
          <ul className="divide-y divide-stone-100 dark:divide-gray-800">
            {excludedMerchants.map((m) => {
              const isBusy = busyMerchant === m && pending;
              return (
                <li key={m} className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3">
                  <span className="text-sm text-slate-600 dark:text-slate-300 truncate">{m}</span>
                  <button
                    onClick={() => clearOverride(m)}
                    disabled={isBusy}
                    className="text-xs font-semibold text-brand-green hover:text-brand-gold disabled:opacity-50"
                  >
                    {isBusy ? "…" : "Restore"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <p className="text-xs text-slate-400 text-center">
        Based on average transaction amount over detected occurrences. Link your accounts via Plaid for automatic sync.
      </p>
    </>
  );
}

"use client";

import { useMemo, useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setRecurringOverride, clearRecurringOverride, setRecurringFrequency, setRecurringExpectedAmount, snoozeStaleSubscription, dismissHint } from "@/app/(app)/actions";
import { subscriptionAlertHintKey, type SubscriptionAlert } from "@/lib/hints";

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
  /** User-pinned expected charge amount in cents; null when no override. */
  expectedCents:    number | null;
  /** ±% band around expectedCents; null when no override. */
  tolerancePct:     number | null;
  /** Latest charge fell outside expected ± tolerance band. */
  amountOutOfBand:  boolean;
  /** Plaid recurring-stream confidence: 'MATURE' (high) | 'EARLY_DETECTION'
   *  (newly spotted) | 'UNKNOWN'. null = detected by our heuristic only. */
  plaidStatus:      "MATURE" | "EARLY_DETECTION" | "UNKNOWN" | null;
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
  { value: "m:2",   label: "Every 2 Months",    months: 2 },
  { value: "m:3",   label: "Quarterly",         months: 3 },
  { value: "m:4",   label: "Every 4 Months",    months: 4 },
  { value: "m:6",   label: "Every 6 Months",    months: 6 },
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

/** Mirrors setStaleSnoozed's formula: (expectedGap × 1.5) + 7. */
function staleSnoozeDays(sub: Subscription): number {
  const gap = sub.frequencyDays ?? Math.max(sub.frequencyMonths, 1) * 30;
  return Math.round(gap * 1.5) + 7;
}

/** Monthly-equivalent cents — mirrors the server helper. Prefers the
 *  user-pinned expectedCents over the computed avgCents when set. */
function monthlyEquivalent(sub: Subscription): number {
  const baseCents = sub.expectedCents ?? sub.avgCents;
  if (sub.frequencyDays && sub.frequencyDays > 0) {
    return Math.round(baseCents * (DAYS_PER_MONTH / sub.frequencyDays));
  }
  const months = sub.frequencyMonths > 0 ? sub.frequencyMonths : 1;
  return Math.round(baseCents / months);
}

/** Per-charge amount the user sees — pinned override wins over computed. */
function chargeCents(sub: Subscription): number {
  return sub.expectedCents ?? sub.avgCents;
}

/**
 * The attention cards (creep / price hikes / possibly cancelled) dismiss for
 * the remainder of the calendar month — the data windows behind them shift
 * monthly (creep compares vs ~3 months ago), so a fresh month resurfaces
 * anything still true. Persisted server-side via the hint-dismissal table
 * (month-scoped keys, see subscriptionAlertHintKey in lib/hints), so a
 * dismiss follows the user across devices.
 */
type DismissableAlert = "creep" | "priceHikes" | "stale";

const ALERT_HINT_SLUG: Record<DismissableAlert, SubscriptionAlert> = {
  creep:      "creep",
  priceHikes: "price_hikes",
  stale:      "stale",
};

function AlertDismissButton({ onDismiss, label, className }: {
  onDismiss: () => void;
  label:     string;
  className: string;
}) {
  return (
    <button
      type="button"
      onClick={onDismiss}
      aria-label={label}
      title="Dismiss for this month"
      className={`absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-full text-base leading-none transition-colors ${className}`}
    >
      ×
    </button>
  );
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

/**
 * Inline expected-amount editor. Two fields: a dollar amount (number
 * input) + a tolerance select. Submit → onSave; Cancel → onCancel.
 * Pre-fills with the user's current override OR the computed average
 * so the first edit is a tweak, not a from-scratch entry.
 */
function AmountEditor({
  sub, busy, onSave, onClear, onCancel,
}: {
  sub:      Subscription;
  busy:     boolean;
  onSave:   (dollars: string, tolerancePct: number) => void;
  onClear:  () => void;
  onCancel: () => void;
}) {
  const initialCents   = sub.expectedCents ?? sub.avgCents;
  const initialDollars = (initialCents / 100).toFixed(2);
  const [dollars, setDollars] = useState(initialDollars);
  const [tolerance, setTolerance] = useState(sub.tolerancePct ?? 15);
  const isOverridden = sub.expectedCents !== null;

  return (
    <div className="w-full mt-2 p-3 bg-stone-50 dark:bg-ink-750 rounded-lg flex flex-wrap items-end gap-3">
      <div>
        <label className="block text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-ink-50/65 mb-1">
          Expected amount
        </label>
        <div className="flex items-center">
          <span className="text-sm text-gray-500 dark:text-ink-50/65 mr-1">$</span>
          <input
            type="text"
            inputMode="decimal"
            value={dollars}
            onChange={(e) => setDollars(e.target.value)}
            disabled={busy}
            className="w-28 px-2 py-1 text-sm border border-stone-200 dark:border-white/5 rounded-md bg-white dark:bg-ink-800 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50"
            aria-label="Expected charge amount in dollars"
            autoFocus
          />
        </div>
      </div>
      <div>
        <label className="block text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-ink-50/65 mb-1">
          Tolerance ±
        </label>
        <select
          value={tolerance}
          onChange={(e) => setTolerance(Number.parseInt(e.target.value, 10))}
          disabled={busy}
          className="px-2 py-1 text-sm border border-stone-200 dark:border-white/5 rounded-md bg-white dark:bg-ink-800 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50"
          aria-label="Tolerance percent"
        >
          {[5, 10, 15, 25, 50].map((p) => (
            <option key={p} value={p}>{p}%</option>
          ))}
        </select>
      </div>
      <div className="flex items-center gap-2 ml-auto">
        {isOverridden && (
          <button
            type="button"
            onClick={onClear}
            disabled={busy}
            className="text-xs font-medium text-gray-500 hover:text-rose-600 dark:hover:text-rose-400 px-2 py-1 rounded-md hover:bg-white dark:hover:bg-ink-800 disabled:opacity-50"
            title="Remove the expected-amount override"
          >
            Clear
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="text-xs font-medium text-gray-500 px-2 py-1 rounded-md hover:bg-white dark:hover:bg-ink-800 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSave(dollars, tolerance)}
          disabled={busy}
          className="text-xs font-semibold text-white bg-brand-green dark:bg-pine-deep hover:bg-emerald-800 dark:hover:bg-evergreen px-3 py-1 rounded-md disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      <p className="w-full text-[11px] text-gray-500 dark:text-ink-50/65 leading-snug">
        We&apos;ll flag any charge outside <strong>{fmt(Math.max(0, Math.round((Number.parseFloat(dollars) || 0) * 100 * (1 - tolerance / 100))))}</strong> – <strong>{fmt(Math.round((Number.parseFloat(dollars) || 0) * 100 * (1 + tolerance / 100)))}</strong>.
      </p>
    </div>
  );
}

export default function SubscriptionsClient({
  subscriptions, totalMonthly, candidates, excludedMerchants, forceIncludedMerchants, creep,
  dismissedAlerts, alertMonth, planAheadUncovered,
}: {
  subscriptions:           Subscription[];
  totalMonthly:            number;
  candidates:              Candidate[];
  excludedMerchants:       string[];
  forceIncludedMerchants:  string[];
  /** Recurring-cost trend vs ~3 months ago (lib/subscriptions/creep). null when
   *  there's nothing meaningful to show. */
  creep?: {
    deltaCents:     number;
    pctChange:      number | null;
    newCount:       number;
    increasedCount: number;
  } | null;
  /** Which attention cards the user already dismissed this month (server-read
   *  from the hint-dismissal table). */
  dismissedAlerts: Record<DismissableAlert, boolean>;
  /** YYYY-MM the server evaluated `dismissedAlerts` against — reused when
   *  writing a dismissal so the read and write can't straddle a month flip. */
  alertMonth: string;
  /** Plan-ahead tie-in: merchants NOT in the fixed-bills bucket. null/absent
   *  = viewer isn't on a completed plan_ahead setup (no chips at all). */
  planAheadUncovered?: string[] | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyMerchant, setBusyMerchant] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerFilter, setPickerFilter] = useState("");
  // Which row's amount editor is open. null = none. Closing on save is
  // handled by router.refresh re-render replacing the array.
  const [editingAmount, setEditingAmount] = useState<string | null>(null);

  // Optimistic layer over the server-read `dismissedAlerts` prop: the card
  // hides instantly, the dismissal persists via dismissHint, and a server
  // failure rolls the card back (failure is loud, not silent — matches
  // ProactiveHint).
  const [locallyDismissed, setLocallyDismissed] = useState<DismissableAlert[]>([]);
  function dismissAlert(key: DismissableAlert) {
    setLocallyDismissed((prev) => (prev.includes(key) ? prev : [...prev, key]));
    startTransition(async () => {
      try {
        await dismissHint(subscriptionAlertHintKey(ALERT_HINT_SLUG[key], alertMonth));
      } catch {
        setLocallyDismissed((prev) => prev.filter((k) => k !== key));
        toast.error("Couldn't save the dismissal. Please try again.");
      }
    });
  }
  const isAlertDismissed = (key: DismissableAlert) =>
    dismissedAlerts[key] || locallyDismissed.includes(key);

  // Optimistic removal: "Not a sub" / exclude drops the row the instant it's
  // clicked instead of waiting on the server round-trip + refresh. useOptimistic
  // auto-reverts when the transition ends without fresh props (i.e. on error,
  // since we only router.refresh() on success), so no manual rollback needed.
  const [optimisticSubs, hideSubOptimistically] = useOptimistic(
    subscriptions,
    (state: Subscription[], hiddenMerchant: string) => state.filter((s) => s.merchant !== hiddenMerchant),
  );

  const forceIncludedSet = useMemo(() => new Set(forceIncludedMerchants), [forceIncludedMerchants]);

  // Plan-ahead coverage chips (teal = in the fixed-bills bucket, amber = eats
  // day-to-day — the method's own palette). null = no chips (other methods).
  const planUncoveredSet = useMemo(
    () => (planAheadUncovered ? new Set(planAheadUncovered) : null),
    [planAheadUncovered],
  );

  const filteredCandidates = useMemo(() => {
    const q = pickerFilter.trim().toLowerCase();
    if (!q) return candidates.slice(0, 30);
    return candidates.filter((c) => c.merchant.toLowerCase().includes(q)).slice(0, 30);
  }, [pickerFilter, candidates]);

  function runOverride(
    merchant: string,
    fn: () => Promise<{ error?: string }>,
    successMsg: string,
    opts?: { optimisticHide?: boolean },
  ) {
    setBusyMerchant(merchant);
    startTransition(async () => {
      // Optimistic updates must be dispatched inside the transition, before
      // the await — the row vanishes immediately and reverts on error.
      if (opts?.optimisticHide) hideSubOptimistically(merchant);
      try {
        const res = await fn();
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        toast.success(successMsg);
        router.refresh();
      } catch {
        toast.error("Couldn't reach the server. Please try again.");
      } finally {
        setBusyMerchant(null);
      }
    });
  }

  function exclude(merchant: string) {
    runOverride(merchant, () => setRecurringOverride(merchant, "exclude"), `${merchant} removed`, { optimisticHide: true });
  }
  function forceInclude(merchant: string) {
    runOverride(merchant, () => setRecurringOverride(merchant, "force_include"), `${merchant} added as subscription`);
    setPickerOpen(false);
    setPickerFilter("");
  }
  function clearOverride(merchant: string) {
    runOverride(merchant, () => clearRecurringOverride(merchant), `${merchant} restored to auto detection`);
  }
  function saveExpectedAmount(merchant: string, dollars: string, tolerancePct: number) {
    const n = Number.parseFloat(dollars);
    if (!Number.isFinite(n) || n <= 0) {
      toast.error("Enter a positive dollar amount");
      return;
    }
    const cents = Math.round(n * 100);
    runOverride(
      merchant,
      () => setRecurringExpectedAmount(merchant, { expectedCents: cents, tolerancePct }),
      `${merchant} expected amount set to $${(cents / 100).toFixed(2)}`,
    );
    setEditingAmount(null);
  }

  function clearExpectedAmount(merchant: string) {
    runOverride(
      merchant,
      () => setRecurringExpectedAmount(merchant, null),
      `${merchant} expected amount cleared`,
    );
    setEditingAmount(null);
  }

  function snoozeStale(sub: Subscription) {
    runOverride(
      sub.merchant,
      () => snoozeStaleSubscription(sub.merchant, sub.frequencyMonths, sub.frequencyDays),
      `${sub.merchant} marked as still active — badge will re-check in ~${staleSnoozeDays(sub)} days`,
    );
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
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-8 text-center">
        <div className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-4 text-2xl" aria-hidden="true">🔁</div>
        <p className="text-base font-semibold text-brand-black dark:text-ink-50 mb-1">Nothing to Show Yet</p>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4 max-w-md mx-auto leading-relaxed">
          Compound looks for charges that repeat — monthly streaming, quarterly insurance,
          annual domains — and groups them here. It needs at least 3 months of transaction
          history to spot a pattern.
        </p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 max-w-md mx-auto">
          Connect a bank account to start your history, or wait a few weeks if you just
          connected — subscriptions will appear here as soon as a rhythm emerges.
        </p>
        <Link
          href="/app/accounts"
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors"
        >
          Connect an account →
        </Link>
      </div>
    );
  }

  // Roll up actionable items so the page leads with money-saving moments
  // before the full list. Stale = likely cancelled, priceChange = went up.
  const staleSubs       = optimisticSubs.filter((s) => s.stale);
  const priceUpSubs     = optimisticSubs.filter((s) => s.priceChange && !s.stale);
  const staleMonthlyOpp = staleSubs.reduce(
    (s, sub) => s + monthlyEquivalent(sub),
    0,
  );
  const priceUpDelta = priceUpSubs.reduce(
    (s, sub) => s + (sub.priceChange?.deltaCents ?? 0),
    0,
  );

  // Attention cards share ONE adaptive row: a lone card spans full width (no
  // empty hole), two split it, three go thirds on large screens. Creep only
  // shows when costs CREPT UP — a flat or falling total isn't a nag-worthy
  // moment. Each card is dismissable for the rest of the month.
  const showCreepCard   = !!creep && creep.deltaCents > 0 && !isAlertDismissed("creep");
  const showPriceUpCard = priceUpSubs.length > 0 && !isAlertDismissed("priceHikes");
  const showStaleCard   = staleSubs.length > 0 && !isAlertDismissed("stale");
  const alertCount = [showCreepCard, showPriceUpCard, showStaleCard].filter(Boolean).length;
  const alertGridCols =
    alertCount >= 3 ? "sm:grid-cols-2 lg:grid-cols-3"
    : alertCount === 2 ? "sm:grid-cols-2"
    : "";

  return (
    <>
      {/* Summary */}
      {optimisticSubs.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {[
            { label: "Subscriptions Found", value: optimisticSubs.length.toString() },
            { label: "Est. Monthly Total",  value: fmt(totalMonthly) },
            { label: "Est. Annual Total",   value: fmt(totalMonthly * 12) },
          ].map(({ label, value }) => (
            <div key={label} className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm px-5 py-4">
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-1">{label}</p>
              <p className="text-xl font-bold text-brand-black dark:text-ink-50">{value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Attention cards: subscription creep + price hikes + likely-cancelled
          subs the user can confirm. Surfaces "found money" moments at the top
          so reviewing subs always pays off. */}
      {alertCount > 0 && (
        <div className={`grid grid-cols-1 ${alertGridCols} gap-4`}>
          {showCreepCard && creep && (
            <div className="relative bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl p-4">
              <AlertDismissButton
                onDismiss={() => dismissAlert("creep")}
                label="Dismiss subscription creep alert for this month"
                className="text-amber-600/70 hover:text-amber-700 hover:bg-amber-100 dark:text-amber-400/70 dark:hover:text-amber-300 dark:hover:bg-amber-900/40"
              />
              <p className="text-xs font-bold uppercase tracking-widest text-amber-600 dark:text-amber-400 mb-1 pr-7">📈 Subscription creep</p>
              <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
                Your recurring costs are up {fmt(creep.deltaCents)}/mo
                {creep.pctChange !== null && Number.isFinite(creep.pctChange) ? <> ({creep.pctChange > 0 ? "+" : ""}{Math.round(creep.pctChange)}%)</> : null}
                {" "}vs 3 months ago
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">
                {[
                  creep.newCount > 0 ? `${creep.newCount} new subscription${creep.newCount === 1 ? "" : "s"}` : null,
                  creep.increasedCount > 0 ? `${creep.increasedCount} price increase${creep.increasedCount === 1 ? "" : "s"}` : null,
                ].filter(Boolean).join(" · ") || "Small charges add up — a quick review usually finds something to trim."}
              </p>
            </div>
          )}
          {showPriceUpCard && (
            <div className="relative bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-2xl p-4">
              <AlertDismissButton
                onDismiss={() => dismissAlert("priceHikes")}
                label="Dismiss price hikes alert for this month"
                className="text-rose-600/70 hover:text-rose-700 hover:bg-rose-100 dark:text-rose-400/70 dark:hover:text-rose-300 dark:hover:bg-rose-900/40"
              />
              <p className="text-xs font-bold uppercase tracking-widest text-rose-600 dark:text-rose-400 mb-1 pr-7">▲ Price hikes detected</p>
              <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
                {priceUpSubs.length} subscription{priceUpSubs.length === 1 ? "" : "s"} went up — {fmt(priceUpDelta)}/mo more
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1 mb-3">
                Call or chat to negotiate — companies often discount rather than lose a customer.
              </p>
              <div className="space-y-1.5">
                {priceUpSubs.slice(0, 3).map((sub) => (
                  <div key={sub.merchant} className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-brand-black dark:text-ink-50 truncate">
                      {sub.icon} {sub.merchant}
                    </span>
                    <span className="shrink-0 text-rose-600 dark:text-rose-400 font-semibold">
                      +{fmt(sub.priceChange!.deltaCents)}/mo
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-gray-500 dark:text-ink-50/65 mt-3 border-t border-rose-200 dark:border-rose-900/40 pt-2">
                Script: &ldquo;I noticed my price went up. I&apos;m considering cancelling — is there a loyalty rate available?&rdquo;
              </p>
            </div>
          )}
          {showStaleCard && (
            <div className="relative bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl p-4">
              <AlertDismissButton
                onDismiss={() => dismissAlert("stale")}
                label="Dismiss possibly-cancelled alert for this month"
                className="text-amber-600/70 hover:text-amber-700 hover:bg-amber-100 dark:text-amber-400/70 dark:hover:text-amber-300 dark:hover:bg-amber-900/40"
              />
              <p className="text-xs font-bold uppercase tracking-widest text-amber-700 dark:text-amber-400 mb-1 pr-7">💸 Possibly cancelled</p>
              <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
                {staleSubs.length} subscription{staleSubs.length === 1 ? "" : "s"} haven&apos;t charged recently — {fmt(staleMonthlyOpp)}/mo
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">
                Still paying? Hit <strong>STILL ACTIVE</strong> to dismiss for one cycle. Actually cancelled? Hit <strong>Not a Sub</strong> to remove it.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Subscription list */}
      {optimisticSubs.length > 0 && (
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
          <div className="divide-y divide-stone-100 dark:divide-white/8">
            {optimisticSubs.map(sub => {
              const isManual = forceIncludedSet.has(sub.merchant);
              const isBusy = busyMerchant === sub.merchant && pending;
              // Plan-ahead chip state: null = no chip (other methods or a
              // stale row — coverage is noise on a possibly-cancelled sub).
              const planChip: "covered" | "uncovered" | null =
                planUncoveredSet === null || sub.stale
                  ? null
                  : planUncoveredSet.has(sub.merchant) ? "uncovered" : "covered";
              const showStrip =
                sub.stale ||
                (!sub.stale && !sub.seenThisMonth && sub.frequencyMonths === 1 && !sub.frequencyDays) ||
                isManual ||
                sub.frequencyMonths > 1 ||
                !!sub.frequencyDays ||
                (!!sub.priceChange && !sub.stale) ||
                sub.expectedCents !== null ||
                (sub.amountOutOfBand && !sub.stale) ||
                sub.plaidStatus !== null ||
                planChip !== null;
              return (
                <div key={sub.merchant} className="px-3 sm:px-5 py-3">
                  {/* Top row: icon + name + amount — always single line */}
                  <div className="flex items-center gap-3">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                      style={{ backgroundColor: `${sub.color}18` }}
                    >
                      {sub.icon}
                    </div>

                    {/* Name + meta */}
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm font-semibold leading-tight truncate ${sub.stale ? "text-gray-500 dark:text-ink-50/65 line-through decoration-1" : "text-brand-black dark:text-ink-50"}`}>
                        {sub.merchant}
                      </p>
                      <p className="text-[11px] text-gray-400 leading-tight mt-0.5 truncate">
                        {sub.category} · Last {new Date(sub.lastDate + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      </p>
                    </div>

                    {/* Amount — right-aligned, always visible */}
                    <div className="text-right shrink-0">
                      <p className={`text-sm font-bold leading-tight ${sub.stale ? "text-gray-500 dark:text-ink-50/65" : "text-brand-black dark:text-ink-50"}`}>
                        {fmt(monthlyEquivalent(sub))}<span className="text-[11px] font-normal text-gray-400">/mo</span>
                      </p>
                      <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                        {sub.frequencyDays
                          ? `${fmt(chargeCents(sub))} / ${sub.frequencyDays === 7 ? "wk" : sub.frequencyDays === 14 ? "2wk" : `${sub.frequencyDays}d`}`
                          : sub.frequencyMonths > 1
                            ? `${fmt(chargeCents(sub))} / ${sub.frequencyMonths}mo`
                            : `${fmt(chargeCents(sub) * 12)} / yr`}
                      </p>
                    </div>
                  </div>

                  {/* Bottom row: badges + controls — only rendered when there's something to show */}
                  {showStrip && <div className="mt-2 ml-12 flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
                    {/* Status badges */}
                    {sub.stale && (
                      <>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-ink-50/65 bg-amber-50 dark:bg-amber-950/30 px-2 py-0.5 rounded-full shrink-0" title="No charge in 1.5x the expected gap — likely cancelled">Possibly Cancelled</span>
                        <button
                          onClick={() => snoozeStale(sub)}
                          disabled={isBusy}
                          className="text-[10px] font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 hover:bg-sky-100 dark:hover:bg-sky-900/50 px-2 py-0.5 rounded-full transition-colors disabled:opacity-40 shrink-0 min-h-[24px]"
                          title={`Mark as still active — badge will re-check in ~${staleSnoozeDays(sub)} days`}
                        >
                          STILL ACTIVE
                        </button>
                      </>
                    )}
                    {!sub.stale && !sub.seenThisMonth && sub.frequencyMonths === 1 && !sub.frequencyDays && (
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-600 bg-amber-50 dark:bg-amber-950/30 px-2 py-0.5 rounded-full shrink-0">Due This Month</span>
                    )}
                    {isManual && (
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-ink-50/65 bg-stone-100 dark:bg-ink-750 px-2 py-0.5 rounded-full shrink-0">Added By You</span>
                    )}
                    {(sub.frequencyMonths > 1 || sub.frequencyDays) && (
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-ink-50/65 bg-stone-100 dark:bg-ink-750 px-2 py-0.5 rounded-full shrink-0">
                        {freqLabelFor(sub)}
                      </span>
                    )}
                    {!sub.stale && sub.plaidStatus === "MATURE" && (
                      <span
                        className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 px-2 py-0.5 rounded-full shrink-0"
                        title="Confirmed recurring by Plaid across your transaction history"
                      >
                        ✓ Confirmed
                      </span>
                    )}
                    {!sub.stale && sub.plaidStatus === "EARLY_DETECTION" && (
                      <span
                        className="text-[10px] font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 px-2 py-0.5 rounded-full shrink-0"
                        title="Recently detected by Plaid — confidence grows with more history"
                      >
                        Newly Detected
                      </span>
                    )}
                    {sub.priceChange && !sub.stale && (
                      <span
                        className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 px-2 py-0.5 rounded-full shrink-0"
                        title={`Was ${fmt(sub.priceChange.prevCents)} → now ${fmt(sub.priceChange.newCents)} (+${Math.round(sub.priceChange.pctUp * 100)}%)`}
                      >
                        ▲ Price Up {fmt(sub.priceChange.deltaCents)}
                      </span>
                    )}
                    {sub.expectedCents !== null && (
                      <span
                        className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 px-2 py-0.5 rounded-full shrink-0"
                        title={`Expected ${fmt(sub.expectedCents)} ± ${sub.tolerancePct ?? 15}%`}
                      >
                        Amount set
                      </span>
                    )}
                    {sub.amountOutOfBand && !sub.stale && (
                      <span
                        className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 px-2 py-0.5 rounded-full shrink-0"
                        title={`Latest charge fell outside ${fmt(sub.expectedCents ?? 0)} ± ${sub.tolerancePct ?? 15}%`}
                      >
                        ⚠ Off expected
                      </span>
                    )}
                    {/* Plan-ahead coverage chip — teal = fixed-bills bucket,
                        amber = comes out of day-to-day (the method's own
                        palette; mirrors the bills-page coverage band). */}
                    {planChip === "covered" && (
                      <span
                        className="text-[10px] font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/30 px-2 py-0.5 rounded-full shrink-0"
                        title="This merchant is in your fixed-bills bucket"
                      >
                        In your plan
                      </span>
                    )}
                    {planChip === "uncovered" && (
                      <Link
                        href="/app/onboarding/three-buckets"
                        className="text-[10px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-900/40 px-2 py-0.5 rounded-full shrink-0 transition-colors"
                        title="Not in your fixed-bills bucket — this comes out of day-to-day spending. Click to add it to your plan."
                      >
                        Not in plan
                      </Link>
                    )}

                    {/* Spacer pushes controls to the right on desktop */}
                    <span className="flex-1 hidden sm:block" />

                    {/* Controls */}
                    <select
                      value={freqValueFor(sub)}
                      onChange={(e) => changeFrequency(sub.merchant, e.target.value)}
                      disabled={isBusy}
                      className="text-[11px] px-2 py-0.5 border border-stone-200 dark:border-white/5 rounded-md bg-white dark:bg-ink-800 text-gray-600 dark:text-ink-50/80 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-30 shrink-0"
                      aria-label={`Billing frequency for ${sub.merchant}`}
                      title="Billing Frequency"
                    >
                      {FREQUENCY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                    <button
                      onClick={() => setEditingAmount((m) => m === sub.merchant ? null : sub.merchant)}
                      disabled={isBusy}
                      className="text-[11px] font-medium text-gray-400 hover:text-brand-green px-2 py-0.5 rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors disabled:opacity-30 shrink-0 min-h-[28px]"
                      title="Set Expected Charge Amount"
                      aria-expanded={editingAmount === sub.merchant}
                    >
                      Edit $
                    </button>
                    <button
                      onClick={() => isManual ? clearOverride(sub.merchant) : exclude(sub.merchant)}
                      disabled={isBusy}
                      className="text-[11px] font-medium text-gray-400 hover:text-rose-600 dark:hover:text-rose-400 px-2 py-0.5 rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors disabled:opacity-30 shrink-0 min-h-[28px]"
                      title={isManual ? "Undo — let auto detection handle this merchant" : "Hide — this is not a subscription"}
                    >
                      {isBusy ? "…" : isManual ? "Undo" : "Not a Sub"}
                    </button>
                  </div>}
                  {editingAmount === sub.merchant && (
                    <AmountEditor
                      sub={sub}
                      busy={isBusy}
                      onSave={(d, t) => saveExpectedAmount(sub.merchant, d, t)}
                      onClear={() => clearExpectedAmount(sub.merchant)}
                      onCancel={() => setEditingAmount(null)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Mark merchant as subscription */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-stone-100 dark:border-white/8 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Missing a Subscription?</p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">Add a merchant we didn&apos;t catch. Future charges will be tracked automatically.</p>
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
              className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-lg text-sm bg-white dark:bg-ink-800 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
              autoFocus
            />
            {filteredCandidates.length === 0 ? (
              <p className="text-xs text-gray-400 px-1">No matching merchants in your recent transactions.</p>
            ) : (
              <ul className="max-h-72 overflow-y-auto divide-y divide-stone-100 dark:divide-white/8 -mx-1">
                {filteredCandidates.map((c) => (
                  <li key={c.merchant} className="flex items-center gap-3 px-1 py-2">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0"
                      style={{ backgroundColor: `${c.color}18` }}
                    >
                      {c.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-brand-black dark:text-ink-50 truncate">{c.merchant}</p>
                      <p className="text-xs text-gray-400">Last charge {fmt(c.lastCents)}</p>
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
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
          <div className="px-4 sm:px-6 py-3 border-b border-stone-100 dark:border-white/8">
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Hidden From This List</p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">Merchants you&apos;ve marked as &ldquo;not a subscription.&rdquo;</p>
          </div>
          <ul className="divide-y divide-stone-100 dark:divide-white/8">
            {excludedMerchants.map((m) => {
              const isBusy = busyMerchant === m && pending;
              return (
                <li key={m} className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3">
                  <span className="text-sm text-gray-600 dark:text-ink-50/80 truncate">{m}</span>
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

      <p className="text-xs text-gray-400 text-center">
        Based on average transaction amount over detected occurrences. Link your accounts via Plaid for automatic sync.
      </p>
    </>
  );
}

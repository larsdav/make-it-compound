"use client";

/**
 * Pay Yourself First dashboard view — rendered on /app when the user's
 * budget method is pay_yourself_first with a completed setup. The simplest
 * dashboard in the system, by design: one number that matters (available to
 * spend), the savings-transfer status, and a plain transaction feed with NO
 * category metadata — the simplicity is the method (CLAUDE.md rule). The feed
 * renders collapsed (FEED_COLLAPSED_ROWS, flagged rows pinned past the fold)
 * behind a show-all expander so the dashboard never becomes a month-long
 * scroll — /app/transactions is the full ledger.
 *
 * Transfer status copy is best-effort framing (CLAUDE.md rule): 'untrackable'
 * (no savings account connected) reads "status unknown", and 'not_detected'
 * reads "not recorded yet" — never "not done"; the client may save to an
 * unconnected account.
 *
 * The 60-day upgrade prompt (dismissible, once) is the on-ramp thesis —
 * don't remove without discussion.
 *
 * With `canEdit` (the /app/budget render, owner only — partners and the home
 * dashboard stay read-only) the savings block carries an inline Edit
 * affordance for the method's one editable number. Saving goes through the
 * onboarding savings-target route, which recomputes both derived values
 * (savings_target_cents, available_to_spend_cents) on every save — never
 * trusted stale (Sprint 6 rule); available-to-spend stays income − target,
 * nothing else. This replaced the separate budget-targets editor section
 * (2026-06-12); the endpoint is unchanged.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import Button from "@/components/ui/Button";
import { fmtCentsRound } from "@/lib/format";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import { parseDollarsToCents, centsToDollarInput } from "@/components/budget/targets/currency";
import { MethodDashboardCard, MethodBadge, FeedFooter, collapseFeed } from "@/components/dashboard/MethodDashboardCard";
import type { PayYourselfFirstSummaryResponse, PayYourselfFirstTargetTypeWire } from "@/schemas/api/responses";

/** Progress fill vs available: green < 80%, amber 80–100%, coral over. */
function progressColor(spent: number, available: number): string {
  if (available <= 0) return "bg-stone-300 dark:bg-ink-700";
  const ratio = spent / available;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

function fmtFeedDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", timeZone: "UTC",
  });
}

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

export default function PayYourselfFirstDashboard({ canEdit = false }: { canEdit?: boolean }) {
  const [data, setData] = useState<PayYourselfFirstSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [flagging, setFlagging] = useState<string | null>(null);
  const [promptHidden, setPromptHidden] = useState(false);
  const [feedExpanded, setFeedExpanded] = useState(false);

  // Inline savings-target editing (canEdit only).
  const [editingTarget, setEditingTarget] = useState(false);
  const [targetType, setTargetType] = useState<PayYourselfFirstTargetTypeWire>("fixed_amount");
  const [amountInput, setAmountInput] = useState("");
  const [pctInput, setPctInput] = useState("");
  const [savingTarget, setSavingTarget] = useState(false);

  const load = useCallback(() => {
    fetch("/api/pay-yourself-first/summary")
      .then((r) => (r.ok ? (r.json() as Promise<PayYourselfFirstSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(); }, [load]);

  // Inline target edits (BudgetTargetsSection below this dashboard on
  // /app/budget) broadcast a saved event — refetch so the numbers reconcile.
  useTargetsSavedListener(load);

  async function toggleFlag(transactionId: string, flagged: boolean) {
    setFlagging(transactionId);
    try {
      const res = await fetch("/api/pay-yourself-first/flag", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, flagged }),
      });
      if (res.ok) {
        // Optimistic local update — no refetch needed for a boolean toggle.
        setData((prev) => prev && {
          ...prev,
          flaggedCount: prev.flaggedCount + (flagged ? 1 : -1),
          transactions: prev.transactions.map((t) =>
            t.id === transactionId ? { ...t, flagged } : t,
          ),
        });
      }
    } finally {
      setFlagging(null);
    }
  }

  async function dismissUpgradePrompt() {
    setPromptHidden(true);
    await fetch("/api/pay-yourself-first/upgrade-prompt/dismiss", { method: "POST" }).catch(() => {});
  }

  function startEditTarget() {
    if (!data) return;
    setTargetType(data.savingsTargetType);
    setAmountInput(data.savingsTargetType === "fixed_amount" ? centsToDollarInput(data.savingsTargetValue) : "");
    setPctInput(data.savingsTargetType === "percentage" ? String(data.savingsTargetValue) : "");
    setEditingTarget(true);
  }

  async function saveTarget() {
    if (!data) return;
    let value: number | null;
    if (targetType === "fixed_amount") {
      value = parseDollarsToCents(amountInput);
      if (value === null || value <= 0) { toast.error("Enter a valid dollar amount"); return; }
      if (data.monthlyIncomeCents !== null && value >= data.monthlyIncomeCents) {
        toast.error("Your savings target can't exceed your income");
        return;
      }
    } else {
      const pct = Number(pctInput);
      if (!Number.isInteger(pct) || pct < 1 || pct > 95) {
        toast.error("Pick a savings percentage between 1 and 95");
        return;
      }
      value = pct;
    }
    setSavingTarget(true);
    try {
      const res = await fetch("/api/onboarding/pay-yourself-first/savings-target", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ savings_target_type: targetType, savings_target_value: value }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(body?.error ?? "Couldn't save your savings target. Please try again.");
        return;
      }
      const body = (await res.json()) as { savingsTargetCents: number; availableToSpendCents: number };
      toast.success(
        `Savings target updated — ${fmtCentsRound(body.availableToSpendCents)}/mo available to spend`,
      );
      setEditingTarget(false);
      load();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingTarget(false);
    }
  }

  if (failed) {
    return (
      <MethodDashboardCard>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your plan right now.{" "}
          <button type="button" onClick={load} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
            Try Again
          </button>
        </p>
      </MethodDashboardCard>
    );
  }

  if (!data) {
    return (
      <MethodDashboardCard role="status" aria-label="Loading your plan">
        <div className="flex flex-col items-center mb-6">
          <div className="h-4 w-48 rounded bg-stone-100 dark:bg-ink-700 animate-pulse mb-3" />
          <div className="h-10 w-36 rounded bg-stone-100 dark:bg-ink-700 animate-pulse mb-4" />
          <div className="h-3 w-full rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse" />
        </div>
        <div className="h-20 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse mb-6" style={{ animationDelay: "80ms" }} />
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${(i + 2) * 80}ms` }} />
          ))}
        </div>
      </MethodDashboardCard>
    );
  }

  const { availableToSpendCents: available, spentCents, remainingCents } = data;
  // Gross basis: part of the target is already met by payroll deferrals, so the
  // rest is what still has to move out of checking. `savingsTargetBasis` is
  // absent on an older server payload, which correctly reads as take-home.
  const onGross = data.savingsTargetBasis === "gross";
  const pretaxCents = onGross ? (data.transferPretaxCents ?? 0) : 0;
  const mustMoveCents = Math.max(0, data.savingsTargetCents - pretaxCents);
  const pct = available > 0 ? Math.min(100, Math.round((spentCents / available) * 100)) : 0;
  // Collapsed feed keeps flagged rows visible — flagging is the feed's one
  // action and the transactions page has no flag affordance.
  const feedRows = collapseFeed(data.transactions, feedExpanded, (t) => t.flagged);

  return (
    <MethodDashboardCard>
      <MethodBadge>Pay Yourself First</MethodBadge>
      {/* ── Top: the number that matters ── */}
      <div className="text-center mb-6">
        <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65 mb-1">
          Available to spend this month
        </p>
        <p className="text-4xl font-bold text-brand-black dark:text-ink-50 tabular-nums mb-4">
          {fmtCentsRound(available)}
        </p>
        <div
          className="h-3 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden"
          role="img"
          aria-label={`Spent ${fmtCentsRound(spentCents)} of ${fmtCentsRound(available)} available`}
        >
          <div className={`h-full ${progressColor(spentCents, available)}`} style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
        <div className="flex items-center justify-between mt-2 text-sm tabular-nums">
          <span className="text-gray-500 dark:text-ink-50/65">
            Spent so far: <strong className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(spentCents)}</strong>
          </span>
          <span className={remainingCents < 0 ? "text-rose-600 dark:text-rose-400 font-semibold" : "text-gray-500 dark:text-ink-50/65"}>
            {remainingCents >= 0
              ? <>Remaining: <strong className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(remainingCents)}</strong></>
              : <>Over by {fmtCentsRound(Math.abs(remainingCents))}</>}
          </span>
        </div>
      </div>

      {/* ── Middle: savings status ── */}
      <div className="rounded-xl bg-off-white dark:bg-ink-750 p-4 mb-6">
        <div className="flex items-center justify-between mb-1">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
            Savings this month
          </p>
          {canEdit && !editingTarget && (
            <button
              type="button"
              onClick={startEditTarget}
              aria-label="Edit savings target"
              className="px-2 py-1 rounded-lg text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-brand-green dark:hover:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[28px]"
            >
              Edit
            </button>
          )}
        </div>
        {canEdit && editingTarget && (
          <div className="flex flex-wrap items-center gap-3 mb-3">
            <div className="inline-flex rounded-xl border border-stone-200 dark:border-white/8 overflow-hidden" role="radiogroup" aria-label="Savings target type">
              {([
                { key: "fixed_amount", label: "Dollar Amount" },
                { key: "percentage",   label: "% of income" },
              ] as const).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={targetType === key}
                  onClick={() => setTargetType(key)}
                  className={`px-3 py-2 text-sm font-semibold min-h-[40px] transition-colors ${
                    targetType === key
                      ? "bg-brand-green dark:bg-pine-deep text-white"
                      : "bg-white dark:bg-ink-700 text-gray-600 dark:text-ink-50/80"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {targetType === "fixed_amount" ? (
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  aria-label="Monthly savings target in dollars"
                  className={`${inputClass} w-32 pl-7`}
                />
              </div>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  inputMode="numeric"
                  value={pctInput}
                  onChange={(e) => setPctInput(e.target.value)}
                  aria-label="Savings target as a percentage of income"
                  className={`${inputClass} w-24 pr-7`}
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">%</span>
              </div>
            )}
            <Button
              type="button"
              onClick={() => void saveTarget()}
              disabled={savingTarget}
              variant="primary"
              size="sm"
              loading={savingTarget}
            >
              {savingTarget ? "Saving…" : "Save"}
            </Button>
            <button
              type="button"
              onClick={() => setEditingTarget(false)}
              disabled={savingTarget}
              className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-700 transition-colors min-h-[40px]"
            >
              Cancel
            </button>
          </div>
        )}
        <p className="text-sm font-bold text-brand-black dark:text-ink-50 tabular-nums mb-1">
          {fmtCentsRound(data.savingsTargetCents)} target
          {data.savingsTargetBasis === "gross" && (
            <span className="ml-1.5 font-normal text-xs text-gray-500 dark:text-ink-50/65">
              of gross pay
            </span>
          )}
        </p>
        {/* Gross basis: name the pre-tax contribution explicitly so the larger
            saved figure is never an unexplained jump, and so the amount that
            still has to leave checking is stated rather than inferred. */}
        {onGross && pretaxCents > 0 && (
          <p className="text-xs text-gray-500 dark:text-ink-50/65 tabular-nums mb-1">
            Includes {fmtCentsRound(pretaxCents)} from your 401(k)/HSA this month
            {mustMoveCents > 0 && <> · {fmtCentsRound(mustMoveCents)} to move from checking</>}
          </p>
        )}
        {data.transferStatus === "detected" && (
          <p className="text-sm text-emerald-700 dark:text-emerald-400">
            ✓ Transfer recorded — {data.transferDetectedAmountCents !== null ? fmtCentsRound(data.transferDetectedAmountCents) : fmtCentsRound(data.savingsTargetCents)}
            {data.transferDetectedDate ? ` on ${fmtFeedDate(data.transferDetectedDate)}` : ""}
          </p>
        )}
        {data.transferStatus === "partial" && (
          <p className="text-sm text-gray-700 dark:text-ink-50/85 tabular-nums">
            {fmtCentsRound(data.transferSavedCents ?? 0)} of {fmtCentsRound(data.savingsTargetCents)} saved so far
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              {onGross
                ? "Counts transfers and paycheck splits into your savings and investment accounts, plus your own 401(k)/HSA. Employer match isn't counted."
                : "Counts transfers and paycheck splits into your savings and investment accounts. Pre-tax 401(k)/HSA isn't included here — your target is a share of take-home pay."}
            </span>
          </p>
        )}
        {data.transferStatus === "not_detected" && (
          <p className="text-sm text-gray-600 dark:text-ink-50/80">
            Transfer not recorded yet
            {new Date().getUTCDate() >= 7 && (
              <span className="block text-xs text-amber-700 dark:text-brand-gold-light mt-0.5">
                A gentle reminder: payday savings work best when the transfer goes out first.
              </span>
            )}
          </p>
        )}
        {data.transferStatus === "untrackable" && (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Transfer status unknown — connect a savings account to track this.
          </p>
        )}
      </div>

      {/* ── 60-day upgrade prompt (dismissible, once) ── */}
      {data.upgradePrompt.eligible && !promptHidden && (
        <div className="rounded-xl border border-brand-green/25 dark:border-emerald-400/25 bg-brand-green/5 dark:bg-emerald-400/5 p-4 mb-6">
          <p className="text-sm text-brand-black dark:text-ink-50 leading-relaxed mb-3">
            You&apos;ve been saving consistently for 2 months — nice work. Ready to see where the
            rest of your money goes?{" "}
            {data.upgradePrompt.hasCoach
              ? "Your coach can help you move to a more detailed method when you're ready."
              : "A more detailed method can show you, when you're ready."}
          </p>
          <div className="flex items-center gap-3">
            {data.upgradePrompt.hasCoach ? (
              <Button href="/app/coach" variant="primary" size="sm">
                Ask my coach
              </Button>
            ) : (
              <Button href="/app/settings/budget-method" variant="primary" size="sm">
                Explore other methods
              </Button>
            )}
            <button
              type="button"
              onClick={() => void dismissUpgradePrompt()}
              className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 min-h-[36px] px-2"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* ── Bottom: recent transactions (no categories — by design) ── */}
      <div>
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
          Recent transactions
        </p>
        {data.transactions.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">No spending yet this month.</p>
        ) : (
          <ul className="space-y-2">
            {feedRows.map((t) => (
              <li key={t.id} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 truncate text-brand-black dark:text-ink-50">
                  {t.merchant}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {fmtFeedDate(t.date)}</span>
                </span>
                <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">{fmtCentsRound(t.amountCents)}</span>
                <button
                  type="button"
                  onClick={() => void toggleFlag(t.id, !t.flagged)}
                  disabled={flagging === t.id}
                  aria-pressed={t.flagged}
                  title={t.flagged ? "Flagged for your coach — click to remove" : "Flag this to discuss with your coach"}
                  className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold min-h-[32px] transition-colors disabled:opacity-50 ${
                    t.flagged
                      ? "bg-amber-100 text-amber-800 dark:bg-ink-750 dark:text-brand-gold-light"
                      : "bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50"
                  }`}
                >
                  {t.flagged ? "⚑ Flagged" : "Flag for review"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {data.transactions.length > 0 && (
          <FeedFooter
            total={data.transactions.length}
            shownCount={feedRows.length}
            expanded={feedExpanded}
            onToggle={() => setFeedExpanded((e) => !e)}
          />
        )}
      </div>
    </MethodDashboardCard>
  );
}

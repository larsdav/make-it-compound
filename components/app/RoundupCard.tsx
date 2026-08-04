"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { applyRoundupToGoal } from "@/app/(app)/actions";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface GoalOption {
  id:   string;
  name: string;
  type: string;
  emoji?: string | null;
  /** When >= target, surface but don't suggest it. */
  current_amount_cents: number;
  target_amount_cents:  number;
}

interface Props {
  /** Total round-up amount across the last 7 days (cents). 0 = hide card. */
  weeklyRoundupCents: number;
  txnCount:           number;
  windowStartIso:     string | null;
  goals:              GoalOption[];
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/**
 * Stable per-week dismissal anchor: the Monday (local time) of the current
 * week, as YYYY-MM-DD. Unlike the round-up window's earliest-transaction
 * date, this doesn't drift as transactions arrive/age out of the rolling
 * window, so a dismissal sticks for the whole week and auto-resets the next.
 */
function currentWeekKey(): string {
  const d = new Date();
  const day = d.getDay();              // 0=Sun … 6=Sat
  const diffToMonday = (day + 6) % 7;  // days since most recent Monday
  d.setDate(d.getDate() - diffToMonday);
  d.setHours(0, 0, 0, 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/**
 * "If you'd rounded up every purchase this week, you'd have saved $X →
 * apply to a goal." Lightweight gamified-saving moment that doesn't
 * move bank money — just records a goal contribution.
 */
export default function RoundupCard({ weeklyRoundupCents, txnCount, windowStartIso, goals }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [applied, setApplied] = useState(false);

  // Persist dismissal per-week so a refresh doesn't bring the card back.
  // Anchored to the current week's Monday (NOT windowStartIso, which drifts
  // as transactions move through the rolling 7-day window) so the dismissal
  // sticks all week and auto-resets next week.
  const storageKey = `mic-roundup-dismissed:${currentWeekKey()}`;
  const dismissed = useSyncExternalStore(
    (cb) => { window.addEventListener("storage", cb); return () => window.removeEventListener("storage", cb); },
    () => localStorage.getItem(storageKey) === "1",
    () => false,
  );

  // Pick a sensible default goal: first non-completed savings/sinking
  // fund the user has. Falls back to the first active goal.
  const eligible = goals.filter((g) => g.current_amount_cents < g.target_amount_cents);
  const defaultGoal = eligible.find((g) => g.type === "savings" || g.type === "sinking_fund")
    ?? eligible[0]
    ?? null;
  const [goalId, setGoalId] = useState<string>(defaultGoal?.id ?? "");

  if (weeklyRoundupCents <= 0 || applied || dismissed || eligible.length === 0) return null;

  const windowLabel = windowStartIso
    ? new Date(windowStartIso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })
    : null;

  function handleApply() {
    if (!goalId) {
      toast.error("Pick a goal to apply to.");
      return;
    }
    startTransition(async () => {
      try {
        const res = await applyRoundupToGoal({ goal_id: goalId, amount_cents: weeklyRoundupCents });
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        setApplied(true);
        const goalName = goals.find((g) => g.id === goalId)?.name ?? "your goal";
        toast.success(
          res.completed
            ? `🎉 ${goalName} is complete!`
            : `Added ${fmt(weeklyRoundupCents)} to ${goalName}`,
        );
        router.refresh();
      } catch (err) {
        // `applied` is only set on success, so the card stays actionable —
        // money must never look moved when the transfer didn't record.
        logClientError("roundup.apply_failed", err, { module: "app.roundup" });
        toastActionError(err, "Couldn't apply the round-up. Check your connection and try again — nothing was moved.");
      }
    });
  }

  return (
    <Card surface={false} shadow={false} className="bg-gradient-to-br from-brand-green/10 to-brand-gold/10 dark:from-brand-green/20 dark:to-brand-gold/15 p-5">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">
            ✨ Round-up this week
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            localStorage.setItem(storageKey, "1");
            window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
          }}
          aria-label="Dismiss round-up card"
          className="text-gray-400 hover:text-gray-600 dark:hover:text-ink-50 transition-colors p-1 -mr-1 -mt-1 rounded-lg shrink-0"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <p className="text-2xl font-bold text-brand-black dark:text-ink-50 tabular-nums mb-1">
        {fmt(weeklyRoundupCents)}
      </p>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">
        If you&apos;d rounded {txnCount} purchase{txnCount === 1 ? "" : "s"} up to the next dollar
        {windowLabel && <> since {windowLabel}</>}.
      </p>
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="flex-1 min-w-0">
          <Select
            value={goalId}
            onChange={(e) => setGoalId(e.target.value)}
            aria-label="Apply round-up to goal"
          >
            {eligible.map((g) => (
              <option key={g.id} value={g.id}>
                {g.emoji ?? "🎯"} {g.name}
              </option>
            ))}
          </Select>
        </div>
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="shrink-0"
          onClick={handleApply}
          disabled={pending || !goalId}
          loading={pending}
        >
          {pending ? "Adding…" : "Apply →"}
        </Button>
      </div>
    </Card>
  );
}

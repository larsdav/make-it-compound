"use client";

/**
 * Family-friendly savings-goal tracker.
 *
 * Each goal renders as a large card: big emoji, big progress bar, current
 * vs. target with a percent badge. Click a card to expand contribution
 * history. Bottom of the card has a "+ Add" button that opens an inline
 * contribute panel — no page navigation, no modal stack.
 *
 * Visual hierarchy is deliberate: this is the screen the kids will look at
 * with the parent, so dollar figures are kept large, dates are conversational
 * ("3 months to go"), and the only color the user sees comes from their own
 * goal-color choice.
 *
 * Uses /api/goals (GET/POST/PATCH/DELETE) + /api/goals/[id]/contribute
 * which the Prompt 1 backend ships.
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

interface Projection {
  monthsRemaining: number | null;
  requiredMonthly: number;
  recentMonthly:   number;
  onTrack:         boolean | null;
  forecastDate:    string | null;
}

interface RecentTransfer {
  date:        string;
  amountCents: number;
  name:        string;
}

interface Goal {
  id:              string;
  title:           string;
  type:            string;
  emoji:           string | null;
  color:           string;
  targetAmount:    number;
  currentAmount:   number;
  targetDate:      string | null;
  isFamilyVisible: boolean;
  status:          string;
  percentComplete: number;
  projection:      Projection;
  accountId?:      string | null;
  accountName?:    string | null;
  recentTransfers?: RecentTransfer[];
}

interface Contribution {
  id:             string;
  amount:         number;
  note:           string | null;
  contributedAt:  string;
}

const PRESET_EMOJI = ["🎯", "🏖️", "🏠", "🚗", "💍", "📚", "✈️", "🎓", "👶", "🐶", "💻", "🛋️", "💰", "🏥"];
const PRESET_COLORS = ["#10B981", "#0891b2", "#7c3aed", "#ec4899", "#f97316", "#eab308", "#475569"];

// Must match GOAL_TYPES in schemas/domain/goals.ts.
const GOAL_TYPE_OPTIONS: Array<{ value: "savings" | "emergency_fund" | "sinking_fund" | "debt_payoff"; label: string }> = [
  { value: "savings",        label: "Savings goal" },
  { value: "emergency_fund", label: "Emergency fund" },
  { value: "sinking_fund",   label: "Sinking fund" },
  { value: "debt_payoff",    label: "Debt payoff" },
];

interface AccountOption {
  id:   string;
  name: string;
  mask: string | null;
}

function fmt(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString()}`;
}

function monthsToWords(m: number | null): string {
  if (m === null) return "no deadline";
  if (m <= 0)     return "this month";
  if (m === 1)   return "1 month to go";
  if (m < 12)    return `${m} months to go`;
  const years = Math.floor(m / 12);
  const rem   = m % 12;
  return rem === 0 ? `${years} ${years === 1 ? "year" : "years"} to go`
                   : `${years}y ${rem}m to go`;
}

export default function VisualGoals({ initialGoals, accounts }: { initialGoals: Goal[]; accounts: AccountOption[] }) {
  const [goals, setGoals]     = useState<Goal[]>(initialGoals);
  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy]       = useState(false);

  // Re-fetch from /api/goals to refresh projections after mutations.
  // For instant feedback we mutate local state FIRST (optimistic) and
  // only call refresh() for the projection-math reconciliation in the
  // background.
  const refresh = useCallback(async () => {
    const res = await fetch("/api/goals", { cache: "no-store" });
    if (!res.ok) return;
    const json = await res.json() as { goals: Goal[] };
    setGoals(json.goals);
  }, []);

  // Optimistic patches. The card re-renders immediately, the API call
  // catches up. On error we toast + roll back via refresh().
  const patchGoal = useCallback((id: string, patch: Partial<Goal>) => {
    setGoals((prev) => prev.map((g) => (g.id === id ? { ...g, ...patch } : g)));
  }, []);
  const addGoalLocal = useCallback((g: Goal) => {
    setGoals((prev) => [...prev, g]);
  }, []);
  const removeGoalLocal = useCallback((id: string) => {
    setGoals((prev) => prev.filter((g) => g.id !== id));
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {goals.length === 0
            ? "No goals yet — add one below to start tracking."
            : `${goals.length} active goal${goals.length === 1 ? "" : "s"}`}
        </p>
        <button
          onClick={() => setAddOpen(true)}
          className="px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          + Add a goal
        </button>
      </div>

      {goals.length === 0 ? (
        <EmptyState onAdd={() => setAddOpen(true)} />
      ) : (
        <ul className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {goals.map((g) => (
            <GoalCard
              key={g.id}
              goal={g}
              onChanged={refresh}
              onOptimisticPatch={patchGoal}
              onOptimisticRemove={removeGoalLocal}
            />
          ))}
        </ul>
      )}

      {addOpen && (
        <AddGoalDialog
          onClose={() => setAddOpen(false)}
          onCreated={(newGoal) => {
            setAddOpen(false);
            addGoalLocal(newGoal);
            void refresh(); // background — let projection numbers catch up
          }}
          busy={busy}
          setBusy={setBusy}
          accounts={accounts}
        />
      )}
    </div>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-8 sm:p-12 text-center">
      <div className="text-4xl sm:text-5xl mb-4" aria-hidden="true">🎯</div>
      <h2 className="text-lg font-bold text-brand-black dark:text-white mb-2">
        What are you saving for?
      </h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 max-w-sm mx-auto">
        Disney trip? New roof? Just an emergency fund? Pick something concrete —
        the visual makes saving feel real.
      </p>
      <button
        onClick={onAdd}
        className="px-6 py-3 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
      >
        Add your first goal
      </button>
    </div>
  );
}

function GoalCard({
  goal, onChanged, onOptimisticPatch, onOptimisticRemove,
}: {
  goal:               Goal;
  onChanged:          () => Promise<void>;
  onOptimisticPatch:  (id: string, patch: Partial<Goal>) => void;
  onOptimisticRemove: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [contributeOpen, setContributeOpen] = useState(false);
  const [contributions, setContributions]   = useState<Contribution[] | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const router = useRouter();

  const isCompleted = goal.currentAmount >= goal.targetAmount;
  const pct = goal.percentComplete;

  async function toggleExpand() {
    const next = !expanded;
    setExpanded(next);
    // Lazy-load contribution history on first expand. Driven by the click
    // handler instead of an effect to avoid setState-in-effect (which fires
    // a cascading render that the React lint rule rejects).
    if (next && contributions === null && !loadingHistory) {
      setLoadingHistory(true);
      try {
        const res = await fetch(`/api/goals/${goal.id}`, { cache: "no-store" });
        if (res.ok) {
          const j = await res.json() as { contributions?: Contribution[] };
          if (j.contributions) setContributions(j.contributions);
        }
      } finally {
        setLoadingHistory(false);
      }
    }
  }

  async function archive() {
    if (!confirm(`Delete "${goal.title}"? Contributions will be lost.`)) return;
    // Optimistic remove — card disappears instantly.
    onOptimisticRemove(goal.id);
    const res = await fetch(`/api/goals/${goal.id}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("Goal archived");
      router.refresh();
    } else {
      toast.error("Could not delete");
      // Rollback by re-fetching the canonical list.
      await onChanged();
    }
  }

  // Wrapped for ContributePanel — optimistically bumps the card's current
  // amount + percent BEFORE the server returns. The eventual onChanged()
  // syncs the projection numbers (recentMonthly / forecastDate).
  function handleContribution(amountCents: number, completed: boolean) {
    const newCurrent = Math.max(goal.currentAmount + amountCents, 0);
    onOptimisticPatch(goal.id, {
      currentAmount:   newCurrent,
      percentComplete: goal.targetAmount > 0
        ? Math.min(Math.round((newCurrent / goal.targetAmount) * 100), 100)
        : 0,
      status: completed ? "completed" : goal.status,
    });
  }

  return (
    <li className={`relative bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden ${isCompleted ? "ring-2 ring-brand-green" : ""}`}>
      {/* Color band at top — uses the user's chosen accent. */}
      <div className="h-2" style={{ backgroundColor: goal.color }} />

      <div className="p-6">
        <div className="flex items-start gap-4 mb-4">
          <span className="text-4xl shrink-0 leading-none" aria-hidden="true">
            {goal.emoji ?? "🎯"}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-lg font-bold text-brand-black dark:text-white">
                {goal.title}
              </h3>
              {goal.isFamilyVisible && (
                <span title="Family-visible" aria-label="Family-visible" className="text-sm">👨‍👩‍👧‍👦</span>
              )}
              {isCompleted && (
                <span className="text-xs font-semibold text-brand-green bg-brand-green/10 px-2 py-0.5 rounded-full">
                  ✓ Reached!
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {monthsToWords(goal.projection.monthsRemaining)}
            </p>
          </div>
          <button
            onClick={archive}
            aria-label="Delete goal"
            className="shrink-0 w-11 h-11 -mr-2 -mt-2 grid place-items-center text-base text-slate-400 hover:text-rose-500 focus:outline-none focus:text-rose-500 focus:ring-2 focus:ring-rose-300 rounded-lg transition-colors"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        {/* Big progress bar */}
        <div className="mb-3">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-2xl font-bold text-brand-black dark:text-white">{fmt(goal.currentAmount)}</span>
            <span className="text-sm text-slate-400 dark:text-slate-500">of {fmt(goal.targetAmount)}</span>
          </div>
          <div
            className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-4 overflow-hidden"
            role="progressbar"
            aria-label={`${goal.title} progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-valuetext={`${pct}% complete`}
          >
            <div
              className={`h-4 rounded-full transition-all duration-700 ease-out ${isCompleted ? "animate-pulse" : ""}`}
              style={{ width: `${pct}%`, backgroundColor: goal.color }}
            />
          </div>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-1.5">{pct}% complete</p>
        </div>

        {/* Pacing line */}
        {goal.projection.requiredMonthly > 0 && !isCompleted && (
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-4">
            {goal.projection.onTrack === true
              ? <>You&apos;re on pace — at <strong>{fmt(goal.projection.recentMonthly)}/mo</strong> recently, you&apos;ll hit this {goal.projection.forecastDate ? `by ${new Date(goal.projection.forecastDate + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", year: "numeric" })}` : "in time"}.</>
              : goal.projection.onTrack === false
              ? <>To finish on time you&apos;d need about <strong>{fmt(goal.projection.requiredMonthly)}/mo</strong>. You&apos;re averaging {fmt(goal.projection.recentMonthly)}/mo.</>
              : <>Saving <strong>{fmt(goal.projection.requiredMonthly)}/mo</strong> hits the goal on time.</>
            }
          </p>
        )}

        {/* Actions */}
        <div className="flex gap-2">
          <button
            onClick={() => setContributeOpen((o) => !o)}
            className="flex-1 px-3 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
          >
            + Add contribution
          </button>
          <button
            onClick={() => void toggleExpand()}
            className="px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
          >
            {expanded ? "Hide" : "History"}
          </button>
        </div>

        {contributeOpen && (
          <ContributePanel
            goalId={goal.id}
            onContribute={handleContribution}
            onDone={async () => { setContributeOpen(false); await onChanged(); }}
            onCancel={() => setContributeOpen(false)}
          />
        )}

        {expanded && (
          <ContributionHistory
            contributions={contributions}
            loading={loadingHistory}
          />
        )}

        {/* Auto-tracked transfers into the linked account. Only shows for
            account-linked goals with at least one confirmed transfer in the
            last 60 days — otherwise hidden so manual-only goals stay clean. */}
        {goal.accountId && goal.recentTransfers && goal.recentTransfers.length > 0 && (
          <div className="mt-4 p-4 bg-stone-50 dark:bg-gray-800 rounded-xl border border-stone-200 dark:border-gray-700">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide mb-2">
              Auto-tracked from {goal.accountName ?? "linked account"}
            </p>
            <ul className="space-y-1.5">
              {goal.recentTransfers.slice(0, 5).map((t, i) => (
                <li key={`${t.date}-${i}`} className="flex justify-between text-sm">
                  <span className="text-slate-600 dark:text-slate-300">
                    {new Date(t.date + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </span>
                  <span className="font-semibold text-brand-green">+{fmt(t.amountCents)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </li>
  );
}

function ContributePanel({
  goalId, onContribute, onDone, onCancel,
}: {
  goalId:       string;
  onContribute: (cents: number, completed: boolean) => void;
  onDone:       () => Promise<void> | void;
  onCancel:     () => void;
}) {
  const [dollars, setDollars] = useState("");
  const [note, setNote]       = useState("");
  const [busy, setBusy]       = useState(false);

  async function save() {
    const cents = Math.round(parseFloat(dollars) * 100);
    if (!Number.isFinite(cents) || cents === 0) {
      toast.error("Enter a dollar amount");
      return;
    }
    // Optimistic: bump the card BEFORE the network round-trip. We don't
    // yet know `completed` server-side, but the goal-cap math gives us a
    // safe optimistic guess (server will reconcile on next refresh).
    onContribute(cents, false);
    setBusy(true);
    try {
      const res = await fetch(`/api/goals/${goalId}/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: cents, note: note.trim() || undefined }),
      });
      const json = await res.json() as { completed?: boolean; error?: string };
      if (!res.ok) {
        toast.error(json.error ?? "Could not save");
        // Roll back the optimistic bump.
        onContribute(-cents, false);
        return;
      }
      toast.success(json.completed ? "🎉 Goal reached!" : "Contribution saved");
      // If the server returned completed=true and we didn't think so,
      // patch local state to reflect that.
      if (json.completed) onContribute(0, true);
      await onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 p-4 bg-stone-50 dark:bg-gray-800 rounded-xl border border-stone-200 dark:border-gray-700">
      <div className="flex gap-2 mb-2">
        <div className="flex-1 relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400" aria-hidden="true">$</span>
          <input
            type="text"
            inputMode="decimal"
            placeholder="Amount"
            value={dollars}
            onChange={(e) => setDollars(e.target.value.replace(/[^\d.-]/g, ""))}
            className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
            autoFocus
          />
        </div>
        <input
          type="text"
          placeholder="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={200}
          className="flex-1 px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>
      <p className="text-xs text-slate-400 mb-3">
        Use a negative number for a withdrawal (e.g., -50).
      </p>
      <div className="flex gap-2">
        <button
          onClick={save}
          disabled={busy}
          className="px-3 py-1.5 bg-brand-green text-white rounded-lg text-xs font-semibold hover:bg-brand-green/90 disabled:opacity-50 transition-colors"
        >
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          onClick={onCancel}
          className="px-3 py-1.5 border border-stone-200 dark:border-gray-600 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-gray-700 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function ContributionHistory({
  contributions, loading,
}: {
  contributions: Contribution[] | null;
  loading:       boolean;
}) {
  if (loading) {
    return (
      <div className="mt-4 p-4 bg-stone-50 dark:bg-gray-800 rounded-xl">
        <p className="text-xs text-slate-400">Loading history…</p>
      </div>
    );
  }
  if (!contributions || contributions.length === 0) {
    return (
      <div className="mt-4 p-4 bg-stone-50 dark:bg-gray-800 rounded-xl">
        <p className="text-xs text-slate-400">No contributions yet.</p>
      </div>
    );
  }
  return (
    <ul className="mt-4 divide-y divide-stone-100 dark:divide-gray-800 max-h-60 overflow-y-auto bg-stone-50 dark:bg-gray-800 rounded-xl px-4">
      {contributions.map((c) => (
        <li key={c.id} className="py-2 flex justify-between items-baseline gap-3 text-sm">
          <div className="min-w-0">
            <p className={c.amount >= 0 ? "font-semibold text-brand-black dark:text-white" : "font-semibold text-rose-600"}>
              {c.amount >= 0 ? "+" : "−"}{fmt(Math.abs(c.amount))}
            </p>
            {c.note && <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{c.note}</p>}
          </div>
          <p className="text-xs text-slate-400 shrink-0">
            {new Date(c.contributedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
          </p>
        </li>
      ))}
    </ul>
  );
}

function AddGoalDialog({
  onClose, onCreated, busy, setBusy, accounts,
}: {
  onClose:   () => void;
  onCreated: (g: Goal) => void;
  busy:      boolean;
  setBusy:   (b: boolean) => void;
  accounts:  AccountOption[];
}) {
  const [title, setTitle]                   = useState("");
  const [emoji, setEmoji]                   = useState("🎯");
  const [color, setColor]                   = useState(PRESET_COLORS[0]!);
  const [targetDollars, setTargetDollars]   = useState("");
  const [targetDate, setTargetDate]         = useState("");
  const [familyVisible, setFamilyVisible]   = useState(true);
  const [type, setType]                     = useState<typeof GOAL_TYPE_OPTIONS[number]["value"]>("savings");
  const [accountId, setAccountId]           = useState<string>("");

  // Modal: Escape closes, body scroll locked while open.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  async function save() {
    const target = Math.round(parseFloat(targetDollars) * 100);
    if (!title.trim()) { toast.error("Give it a name"); return; }
    if (!Number.isFinite(target) || target <= 0) { toast.error("Target amount required"); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title:           title.trim(),
          type,
          emoji,
          color,
          targetAmount:    target,
          targetDate:      targetDate || undefined,
          isFamilyVisible: familyVisible,
          accountId:       accountId || undefined,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({ error: "Could not create" }));
        toast.error(j.error ?? "Could not create");
        return;
      }
      const j = await res.json() as { id: string };
      toast.success("Goal added");
      // Synthesize a Goal payload that matches /api/goals — the next
      // refresh() will fill in projection numbers from the server.
      const linkedAccount = accountId ? accounts.find((a) => a.id === accountId) ?? null : null;
      const newGoal: Goal = {
        id:              j.id,
        title:           title.trim(),
        type,
        emoji,
        color,
        targetAmount:    target,
        currentAmount:   0,
        targetDate:      targetDate || null,
        isFamilyVisible: familyVisible,
        status:          "active",
        accountId:       linkedAccount?.id ?? null,
        accountName:     linkedAccount?.name ?? null,
        recentTransfers: [],
        percentComplete: 0,
        projection: {
          monthsRemaining: null,
          requiredMonthly: target,
          recentMonthly:   0,
          onTrack:         null,
          forecastDate:    null,
        },
      };
      onCreated(newGoal);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-goal-title"
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-gray-900 rounded-2xl shadow-xl max-w-md w-full p-6 max-h-[90vh] overflow-y-auto"
      >
        <h2 id="add-goal-title" className="text-lg font-bold text-brand-black dark:text-white mb-5">
          New savings goal
        </h2>

        <div className="space-y-4">
          <div>
            <label htmlFor="g-title" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 uppercase tracking-wider">Name</label>
            <input
              id="g-title"
              type="text"
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Disney Trip"
              className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
              autoFocus
            />
          </div>

          <div>
            <label htmlFor="g-type" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 uppercase tracking-wider">Type</label>
            <select
              id="g-type"
              value={type}
              onChange={(e) => setType(e.target.value as typeof type)}
              className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
            >
              {GOAL_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="g-account" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 uppercase tracking-wider">
              Linked account <span className="font-normal normal-case tracking-normal text-slate-400">(optional)</span>
            </label>
            <select
              id="g-account"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
            >
              <option value="">None — track manually</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>
              ))}
            </select>
            {accountId && (
              <p className="text-xs text-slate-400 mt-1.5">Progress will follow this account&apos;s balance from today forward.</p>
            )}
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2 uppercase tracking-wider">Icon</p>
            <div className="flex flex-wrap gap-2">
              {PRESET_EMOJI.map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => setEmoji(e)}
                  className={`text-2xl w-11 h-11 rounded-xl border-2 transition-all ${emoji === e ? "border-brand-green scale-110" : "border-transparent hover:border-stone-200"}`}
                  aria-label={`Use ${e}`}
                >
                  {e}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2 uppercase tracking-wider">Color</p>
            <div className="flex gap-2 flex-wrap">
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`w-9 h-9 rounded-full border-2 transition-all ${color === c ? "border-brand-black dark:border-white scale-110" : "border-transparent"}`}
                  style={{ backgroundColor: c }}
                  aria-label={`Use color ${c}`}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="g-target" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 uppercase tracking-wider">Target</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400" aria-hidden="true">$</span>
                <input
                  id="g-target"
                  type="text"
                  inputMode="decimal"
                  value={targetDollars}
                  onChange={(e) => setTargetDollars(e.target.value.replace(/[^\d.]/g, ""))}
                  placeholder="5000"
                  className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
                />
              </div>
            </div>
            <div>
              <label htmlFor="g-date" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 uppercase tracking-wider">By (optional)</label>
              <input
                id="g-date"
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
              />
            </div>
          </div>

          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={familyVisible}
              onChange={(e) => setFamilyVisible(e.target.checked)}
              className="w-4 h-4 rounded border-stone-300 text-brand-green focus:ring-brand-green"
            />
            <span className="text-sm text-slate-600 dark:text-slate-300">
              Show on the household share link <span aria-hidden="true">👨‍👩‍👧‍👦</span>
            </span>
          </label>
        </div>

        <div className="flex gap-3 mt-6">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="flex-1 py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 disabled:opacity-50 transition-colors"
          >
            {busy ? "Saving…" : "Add goal"}
          </button>
        </div>
      </div>
    </div>
  );
}

"use client";

/**
 * Coach-side goal proposal panel — embedded in /coach/clients/[id] sidebar.
 *
 *   • Inline "Propose" form (emoji, title, amount, deadline, optional rationale).
 *   • Per-proposal status badge + Withdraw action for open proposals.
 *   • Read-only for admin bypass (we still render history so admin can see
 *     what was proposed, but no buttons).
 */

import { useState, useTransition, useId } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { GoalProposal } from "@/lib/coach/goal-proposals";
import { proposeGoal, withdrawGoalProposal } from "@/app/(coach)/coach/clients/[id]/goal-proposals.actions";
import Input from "@/components/ui/Input";
import Textarea from "@/components/ui/Textarea";
import Button from "@/components/ui/Button";
import { fmtCentsRound as fmt } from "@/lib/format";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  customerId:       string;
  initialProposals: GoalProposal[];
  readOnly?:        boolean;       // true for admin bypass
}

const STATUS_STYLE: Record<GoalProposal["status"], string> = {
  proposed:  "bg-amber-100 text-amber-700",
  accepted:  "bg-emerald-100 text-emerald-700",
  declined:  "bg-rose-100 text-rose-700",
  withdrawn: "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80",
};

export default function GoalProposalsPanel({ customerId, initialProposals, readOnly }: Props) {
  const router = useRouter();
  const formId = useId();
  const [proposals, setProposals] = useState(initialProposals);
  const [show, setShow] = useState(false);
  const [pending, startTransition] = useTransition();

  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [rationale, setRationale] = useState("");

  const openCount = proposals.filter((p) => p.status === "proposed").length;

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t || !amount) return;
    const cents = Math.round(parseFloat(amount) * 100);
    const tmpId = `tmp-${crypto.randomUUID()}`;
    const optimistic: GoalProposal = {
      id: tmpId, coachId: "", clientId: customerId,
      title: t, rationale: rationale.trim() || null,
      targetCents: cents, targetDate: targetDate || null, emoji: null,
      status: "proposed", acceptedGoalId: null, decidedAt: null,
      createdAt: new Date().toISOString(),
    };
    setProposals((prev) => [optimistic, ...prev]);
    setTitle(""); setAmount(""); setTargetDate(""); setRationale(""); setShow(false);
    startTransition(async () => {
      try {
        const res = await proposeGoal({
          customerId, title: t, targetAmount: amount,
          targetDate: targetDate || undefined,
          rationale: rationale.trim() || undefined,
        });
        if (!res.ok) {
          setProposals((prev) => prev.filter((p) => p.id !== tmpId));
          toast.error(res.error);
        } else {
          toast.success("Proposal sent to client");
          router.refresh();
        }
      } catch (err) {
        logClientError("coach.goal_propose_failed", err, { module: "coach.goal-proposals" });
        setProposals((prev) => prev.filter((p) => p.id !== tmpId));
        toastActionError(err, "Couldn't send the proposal. Check your connection and try again.");
      }
    });
  }

  function withdraw(p: GoalProposal) {
    if (!confirm(`Withdraw "${p.title}"? The client will no longer see it.`)) return;
    const prev = proposals;
    setProposals((curr) => curr.map((x) => x.id === p.id ? { ...x, status: "withdrawn" as const } : x));
    startTransition(async () => {
      try {
        const res = await withdrawGoalProposal({ customerId, proposalId: p.id });
        if (!res.ok) {
          setProposals(prev);
          toast.error(res.error);
        }
      } catch (err) {
        logClientError("coach.goal_withdraw_failed", err, { module: "coach.goal-proposals" });
        setProposals(prev);
        toastActionError(err, "Couldn't withdraw the proposal. Check your connection and try again.");
      }
    });
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm" aria-labelledby={`${formId}-h`}>
      <header className="flex items-baseline justify-between mb-1">
        <h2 id={`${formId}-h`} className="text-sm font-bold text-brand-black dark:text-ink-50">
          Goal proposals
          {openCount > 0 && (
            <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-700">
              {openCount} pending
            </span>
          )}
        </h2>
        {!readOnly && (
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px] px-2"
            title={show ? "Cancel" : "Draft a savings goal the client one-clicks to accept"}
          >
            {show ? "Cancel" : "+ Propose"}
          </button>
        )}
      </header>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-1">
        Client sees this on their dashboard and accepts with one tap.
      </p>
      <p className="text-[10px] text-gray-500 dark:text-ink-50/65 mb-4">
        Proposals are coaching guidance only — not regulated financial advice.
      </p>

      {show && !readOnly && (
        <form onSubmit={onSubmit} className="space-y-2 mb-4">
          <Input
            type="text"
            aria-label="What should they save for?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What should they save for?"
            required
            maxLength={100}
            autoFocus
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="$ target"
              required
              inputMode="decimal"
              aria-label="Goal target amount in dollars"
              className="flex-1 rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            <input
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              min={new Date().toISOString().slice(0, 10)}
              className="flex-1 rounded-lg border border-stone-200 dark:border-white/5 px-2 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50"
            />
          </div>
          <Textarea
            aria-label="Why this matters (optional)"
            rows={2}
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            placeholder="Why this matters (optional)"
            maxLength={1000}
          />
          <div className="text-right">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={pending}
              disabled={!title.trim() || !amount}
            >
              {pending ? "Sending…" : "Send proposal"}
            </Button>
          </div>
        </form>
      )}

      {proposals.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 italic py-2" role="status">
          No proposals yet.
        </p>
      ) : (
        <ul className="space-y-3">
          {proposals.map((p) => (
            <li key={p.id} className="border-t border-stone-100 dark:border-white/8 first:border-t-0 pt-3 first:pt-0">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-sm font-semibold text-brand-black dark:text-ink-50 truncate">{p.title}</p>
                <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full whitespace-nowrap ${STATUS_STYLE[p.status]}`}>
                  {p.status}
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 tabular-nums">
                {fmt(p.targetCents)}{p.targetDate && ` by ${p.targetDate}`}
              </p>
              {p.status === "proposed" && !readOnly && !p.id.startsWith("tmp-") && (
                <button
                  type="button"
                  onClick={() => withdraw(p)}
                  disabled={pending}
                  className="text-[11px] font-semibold text-gray-500 dark:text-ink-50/65 hover:text-rose-600 mt-1.5 min-h-[24px] px-1"
                  title="Pull this back so the client no longer sees it"
                >
                  Withdraw
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

"use client";

/**
 * Client-side incoming-proposal SUBSECTION, composed inside CoachHubCard
 * (components/app/CoachHubCard.tsx) — the single "From your coach" card.
 * This component owns only its body (no outer card surface/header); the hub
 * supplies the single header + gold accent all three coach subsections share.
 *
 * Auto-hides if there are no open proposals. Accept creates a real
 * compound-core.goals row + revalidates /app/goals so it appears on the
 * goals page immediately.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { GoalProposal } from "@/lib/coach/goal-proposals";
import { acceptGoalProposal, declineGoalProposal } from "@/app/(app)/app/coach-goal-proposals.actions";
import Button from "@/components/ui/Button";
import { fmtCentsRound as fmt } from "@/lib/format";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  initialProposals: GoalProposal[];
}

export default function CoachGoalProposalCard({ initialProposals }: Props) {
  const router = useRouter();
  const [proposals, setProposals] = useState(initialProposals);
  const [pending, startTransition] = useTransition();

  if (proposals.length === 0) return null;

  function accept(p: GoalProposal) {
    setProposals((prev) => prev.filter((x) => x.id !== p.id));
    startTransition(async () => {
      try {
        const res = await acceptGoalProposal({ proposalId: p.id });
        if (!res.ok) {
          setProposals((prev) => [p, ...prev]);
          toast.error(res.error);
        } else {
          toast.success("Goal added — find it on the Goals page");
          router.refresh();
        }
      } catch (err) {
        // Put the proposal back: a silently-vanished proposal reads as accepted,
        // but no goal was created.
        logClientError("coach.goal_accept_failed", err, { module: "app.coach-goal-proposals" });
        setProposals((prev) => [p, ...prev]);
        toastActionError(err, "Couldn't accept the goal. Check your connection and try again.");
      }
    });
  }

  function decline(p: GoalProposal) {
    if (!confirm(`Decline "${p.title}"? Your coach will see this was declined.`)) return;
    setProposals((prev) => prev.filter((x) => x.id !== p.id));
    startTransition(async () => {
      try {
        const res = await declineGoalProposal({ proposalId: p.id });
        if (!res.ok) {
          setProposals((prev) => [p, ...prev]);
          toast.error(res.error);
        } else {
          router.refresh();
        }
      } catch (err) {
        logClientError("coach.goal_decline_failed", err, { module: "app.coach-goal-proposals" });
        setProposals((prev) => [p, ...prev]);
        toastActionError(err, "Couldn't decline the goal. Check your connection and try again.");
      }
    });
  }

  return (
    <div>
      <h3 id="coach-hub-goals-heading" className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wide mb-1">
        Goal proposals
        <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-gold/20 text-amber-700 normal-case tracking-normal">
          {proposals.length}
        </span>
      </h3>
      <p className="text-[10px] text-gray-400 dark:text-ink-50/50 mb-3">
        Coaching guidance only — not regulated financial advice. Review with a licensed professional before making major financial decisions.
      </p>
      <ul className="space-y-3">
        {proposals.map((p) => (
          <li key={p.id} className="border-t border-stone-100 dark:border-white/8 first:border-t-0 pt-3 first:pt-0">
            <p className="text-base font-semibold text-brand-black dark:text-ink-50">
              {p.emoji && <span aria-hidden="true" className="mr-1.5">{p.emoji}</span>}
              {p.title}
            </p>
            <p className="text-sm text-gray-500 mt-1">
              Target: <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">{fmt(p.targetCents)}</span>
              {p.targetDate && <> by {new Date(p.targetDate + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}</>}
            </p>
            {p.rationale && (
              <p className="text-sm text-gray-600 dark:text-ink-50/65 mt-2 italic leading-relaxed">
                &ldquo;{p.rationale}&rdquo;
              </p>
            )}
            <div className="flex gap-2 mt-3">
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => accept(p)}
                disabled={pending}
                title="Add this as a savings goal"
              >
                Accept
              </Button>
              <button
                type="button"
                onClick={() => decline(p)}
                disabled={pending}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-stone-200 dark:border-white/5 text-sm font-semibold text-gray-500 hover:text-rose-600 hover:border-rose-200 disabled:opacity-50"
              >
                Decline
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

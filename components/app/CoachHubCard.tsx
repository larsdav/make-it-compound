/**
 * Single "From your coach" hub card — composes the three coach-issued
 * dashboard surfaces (goal proposals, action items, homework) as stacked
 * subsections under one header, instead of three separate back-to-back
 * cards that used to render one after another (and only one of which
 * arbitrarily carried a gold accent border).
 *
 * Each subsection is its own component and owns its own state/mutations —
 * this wrapper only supplies the shared card surface, the divider rhythm
 * between whichever subsections have content, and an a11y <section> landmark
 * per subsection. The single visible heading lives OUTSIDE this component
 * (the parent's eyebrow "From {coachName}" heading) — pass its id as
 * `headingId` so the card surface labels itself off that one heading rather
 * than rendering its own duplicate. Auto-hides entirely when the client has
 * nothing from their coach.
 */

import Card from "@/components/ui/Card";
import type { ActionItem } from "@/lib/coach/action-items";
import type { Assignment } from "@/lib/coach/assignments";
import type { GoalProposal } from "@/lib/coach/goal-proposals";
import CoachGoalProposalCard from "@/components/app/CoachGoalProposalCard";
import CoachActionItemsCard from "@/components/app/CoachActionItemsCard";
import HomeworkCard from "@/components/app/HomeworkCard";

interface Props {
  initialProposals: GoalProposal[];
  initialItems: ActionItem[];
  initialAssignments: Assignment[];
  coachName: string | null;
  /** id of the single visible "From {coachName}" heading rendered by the parent. */
  headingId: string;
}

export default function CoachHubCard({ initialProposals, initialItems, initialAssignments, coachName, headingId }: Props) {
  if (initialProposals.length === 0 && initialItems.length === 0 && initialAssignments.length === 0) {
    return null;
  }

  return (
    <Card bordered className="p-5 border-l-4 border-brand-gold" aria-labelledby={headingId}>
      <div className="space-y-4 divide-y divide-stone-100 dark:divide-white/8 [&>*:not(:first-child)]:pt-4">
        {initialProposals.length > 0 && (
          <section aria-labelledby="coach-hub-goals-heading">
            <CoachGoalProposalCard initialProposals={initialProposals} />
          </section>
        )}
        {initialItems.length > 0 && (
          <section aria-labelledby="coach-hub-items-heading">
            <CoachActionItemsCard initialItems={initialItems} />
          </section>
        )}
        {initialAssignments.length > 0 && (
          <section aria-labelledby="coach-hub-homework-heading">
            <HomeworkCard initialAssignments={initialAssignments} coachName={coachName} />
          </section>
        )}
      </div>
    </Card>
  );
}

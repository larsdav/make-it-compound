"use server";

/**
 * Coach-side goal proposal actions: propose + withdraw.
 * Admin bypass refused (read-only boundary).
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { create, withdrawByCoach } from "@/lib/coach/goal-proposals";
import { auditAction } from "@/lib/audit";

type Result = { ok: true; id?: string } | { ok: false; error: string };

export async function proposeGoal(input: {
  customerId:    string;
  title:         string;
  rationale?:    string;
  targetAmount:  string;       // dollar string e.g. "1500.00"
  targetDate?:   string;
  emoji?:        string;
}): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, input.customerId);
  if (!access.ok)            return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass)  return { ok: false, error: "Admin view is read-only" };

  const cents = Math.round(parseFloat(input.targetAmount || "0") * 100);
  if (!Number.isFinite(cents) || cents <= 0) return { ok: false, error: "Enter a target amount greater than $0" };

  const res = await create({
    coachId:     user.id,
    clientId:    input.customerId,
    title:       input.title,
    rationale:   input.rationale ?? null,
    targetCents: cents,
    targetDate:  input.targetDate ?? null,
    emoji:       input.emoji ?? null,
  });
  if (!res.ok) return { ok: false, error: res.error };

  void auditAction({
    userId:       user.id,
    action:       "coach.goal_proposal.created",
    resourceType: "client",
    resourceId:   input.customerId,
    success:      true,
    metadata:     { proposal_id: res.id, target_cents: cents },
  });
  void logCoachAccess({
    coachId: user.id, customerId: input.customerId,
    action:  "goal_proposal.create", metadata: { proposal_id: res.id },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app");
  return { ok: true, id: res.id };
}

export async function withdrawGoalProposal(input: {
  customerId: string;
  proposalId: string;
}): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, input.customerId);
  if (!access.ok)           return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only" };

  const res = await withdrawByCoach(user.id, input.proposalId);
  if (!res.ok) return { ok: false, error: "Proposal already decided" };
  void auditAction({
    userId:       user.id,
    action:       "coach.goal_proposal.withdrawn",
    resourceType: "client",
    resourceId:   input.customerId,
    success:      true,
    metadata:     { proposal_id: input.proposalId },
  });
  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app");
  return { ok: true };
}

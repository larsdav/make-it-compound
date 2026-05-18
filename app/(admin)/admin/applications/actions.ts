"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  approveCoachApplication,
  rejectCoachApplication,
} from "@/lib/coach/applications";
import {
  sendCoachApprovedEmail,
  sendCoachRejectedEmail,
} from "@/lib/email";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) throw new Error("Unauthorized");
  const { data: p } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (p?.role !== "admin") throw new Error("Unauthorized");
  return user.id;
}

async function getApplicantContext(applicantId: string): Promise<{ email: string | null; name: string }> {
  const admin = createAdminClient();
  const [{ data: profile }, { data: authData }] = await Promise.all([
    admin.from("coach_profiles").select("display_name").eq("id", applicantId).maybeSingle(),
    admin.auth.admin.getUserById(applicantId),
  ]);
  return {
    email: authData?.user?.email ?? null,
    name:  profile?.display_name ?? "Coach",
  };
}

export async function approveApplication(formData: FormData): Promise<void> {
  const actorId     = await assertAdmin();
  const applicantId = String(formData.get("applicantId") ?? "");
  if (!applicantId) throw new Error("Missing applicantId");

  const result = await approveCoachApplication(applicantId, actorId);
  if (!result.ok) throw new Error(result.error ?? "approve_failed");

  const { email, name } = await getApplicantContext(applicantId);
  if (email && result.connectionCode) {
    void sendCoachApprovedEmail({ email, coachName: name, connectionCode: result.connectionCode })
      .catch((e) => console.error("[admin/applications] approve email failed:", e instanceof Error ? e.message : e));
  }

  void auditAction({
    userId:       actorId,
    action:       "coach.application_approved",
    resourceType: "coach_application",
    resourceId:   applicantId,
    success:      true,
    metadata:     { connection_code: result.connectionCode },
  });
  revalidatePath("/admin/applications");
  revalidatePath("/admin");
}

export async function rejectApplication(formData: FormData): Promise<void> {
  const actorId     = await assertAdmin();
  const applicantId = String(formData.get("applicantId") ?? "");
  const reason      = String(formData.get("reason") ?? "").trim();
  if (!applicantId)         throw new Error("Missing applicantId");
  if (reason.length < 3)    throw new Error("Rejection reason required");
  if (reason.length > 2000) throw new Error("Rejection reason too long");

  const result = await rejectCoachApplication(applicantId, reason);
  if (!result.ok) throw new Error(result.error ?? "reject_failed");

  const { email, name } = await getApplicantContext(applicantId);
  if (email) {
    void sendCoachRejectedEmail({ email, coachName: name, reason })
      .catch((e) => console.error("[admin/applications] reject email failed:", e instanceof Error ? e.message : e));
  }

  void auditAction({
    userId:       actorId,
    action:       "coach.application_rejected",
    resourceType: "coach_application",
    resourceId:   applicantId,
    success:      true,
    metadata:     { reason },
  });
  revalidatePath("/admin/applications");
  revalidatePath("/admin");
}

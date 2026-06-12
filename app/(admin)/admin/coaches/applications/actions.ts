"use server";

import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { approveCoachApplication, rejectCoachApplication } from "@/lib/coach/applications";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import { sendCoachApprovedEmail, sendCoachApplicationRejectedEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "admin.coaches.applications.actions" });

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  if (!adminEmail || user.email?.toLowerCase() !== adminEmail) throw new Error("Unauthorized");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") throw new Error("Unauthorized");

  return user.id;
}

export type AdminActionResult =
  | { ok: true; connectionCode?: string }
  | { ok: false; error: string };

export async function adminApproveCoach(coachId: string): Promise<AdminActionResult> {
  let adminId: string;
  try {
    adminId = await assertAdmin();
  } catch {
    return { ok: false, error: "Unauthorized" };
  }

  const env = await getEnvAsync();
  const coachRow = await env.DB_CORE
    .prepare("SELECT display_name, email FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ display_name: string; email: string | null }>();

  if (!coachRow) return { ok: false, error: "Coach profile not found." };

  const approval = await approveCoachApplication(coachId, adminId);
  if (!approval.ok) return { ok: false, error: approval.error ?? "Approval failed." };

  if (coachRow.email && approval.connectionCode) {
    await sendCoachApprovedEmail({
      email:          coachRow.email,
      coachName:      coachRow.display_name,
      connectionCode: approval.connectionCode,
      // Neutral display name of their application answer; null/undefined
      // (answered "Not sure yet" or re-approval) omits the method line.
      methodName: approval.preferredBudgetMethod
        ? BUDGET_METHOD_INFO[approval.preferredBudgetMethod].name
        : null,
    }).catch((e) => log.error("coach_approved_email_failed", { coachId, err: e }));
  }

  const headersList = await headers();
  const ip = headersList.get("cf-connecting-ip") ?? headersList.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

  await auditAction({
    userId:       adminId,
    action:       "coach.application_approved",
    resourceType: "coach_application",
    resourceId:   coachId,
    success:      true,
    metadata:     { ip, approvedCoachId: coachId, alreadyApproved: approval.alreadyApproved ?? false },
  });

  return { ok: true, connectionCode: approval.connectionCode };
}

export async function adminRejectCoach(coachId: string, reason: string): Promise<AdminActionResult> {
  let adminId: string;
  try {
    adminId = await assertAdmin();
  } catch {
    return { ok: false, error: "Unauthorized" };
  }

  const env = await getEnvAsync();
  const coachRow = await env.DB_CORE
    .prepare("SELECT display_name, email FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ display_name: string; email: string | null }>();

  if (!coachRow) return { ok: false, error: "Coach profile not found." };

  const rejection = await rejectCoachApplication(coachId, adminId, reason.trim());
  if (!rejection.ok) return { ok: false, error: rejection.error ?? "Rejection failed." };

  if (coachRow.email) {
    await sendCoachApplicationRejectedEmail({
      email:     coachRow.email,
      coachName: coachRow.display_name,
      reason:    reason.trim(),
    }).catch((e) => log.error("coach_rejected_email_failed", { coachId, err: e }));
  }

  const headersList = await headers();
  const ip = headersList.get("cf-connecting-ip") ?? headersList.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

  await auditAction({
    userId:       adminId,
    action:       "coach.application_rejected",
    resourceType: "coach_application",
    resourceId:   coachId,
    success:      true,
    metadata:     { ip, rejectedCoachId: coachId, reason: reason.trim() },
  });

  return { ok: true };
}

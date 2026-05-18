"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { validateInput } from "@/lib/validate";
import {
  setOnboardingStepSchema,
  ONBOARDING_TOTAL_STEPS,
} from "@/schemas/domain/lifecycle";

/**
 * Onboarding state lives on the profiles row so a user who drops off
 * mid-wizard resumes on the same step from any device. Each transition
 * records an audit_log entry — that gives us per-step completion analytics
 * without a separate events table.
 */

async function requireUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  return { supabase, user };
}

/**
 * Persist the user's onboarding step. Idempotent — calling with the same
 * step twice is a no-op. Going backwards is allowed (user clicked Back).
 */
export async function setOnboardingStep(input: { step: number }) {
  const parsed = validateInput(input, setOnboardingStepSchema);
  if (!parsed.ok) return { error: parsed.error };

  const { supabase, user } = await requireUser();
  const { step } = parsed.data;

  const { data: existing } = await supabase
    .from("profiles")
    .select("onboarding_step, onboarding_completed_at")
    .eq("id", user.id)
    .single();

  // Skip the write if already at this step AND not retreating from completed.
  if (existing?.onboarding_step === step && !existing.onboarding_completed_at) {
    return {};
  }

  const { error } = await supabase
    .from("profiles")
    .update({ onboarding_step: step })
    .eq("id", user.id);

  if (error) return { error: toUserMessage(error) };

  // Audit each forward step transition so we can build a funnel.
  if ((existing?.onboarding_step ?? 0) < step) {
    void auditAction({
      userId: user.id,
      action: "onboarding.step_advanced",
      resourceType: "profile",
      resourceId: user.id,
      success: true,
      metadata: { from: existing?.onboarding_step ?? 0, to: step },
    });
  }

  return {};
}

/**
 * Mark onboarding complete. Idempotent — subsequent calls don't reset the
 * timestamp. After this, middleware lets the user reach /app/*.
 */
export async function completeOnboarding() {
  const { supabase, user } = await requireUser();

  const { data: existing } = await supabase
    .from("profiles")
    .select("onboarding_completed_at")
    .eq("id", user.id)
    .single();

  if (existing?.onboarding_completed_at) {
    // Already complete — don't overwrite the original timestamp.
    return {};
  }

  const completedAt = new Date().toISOString();
  const { error } = await supabase
    .from("profiles")
    .update({
      onboarding_step:         ONBOARDING_TOTAL_STEPS - 1,
      onboarding_completed_at: completedAt,
    })
    .eq("id", user.id);

  if (error) return { error: toUserMessage(error) };

  void auditAction({
    userId: user.id,
    action: "onboarding.completed",
    resourceType: "profile",
    resourceId: user.id,
    success: true,
    metadata: { completed_at: completedAt },
  });

  // Welcome email + in-app notification. Fire-and-forget so a Resend hiccup
  // doesn't block the user from landing on the app dashboard.
  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();
  const firstName = profile?.full_name?.split(" ")[0] ?? null;
  const email     = user.email ?? null;

  if (email) {
    const { sendWelcomeEmail } = await import("@/lib/email");
    void sendWelcomeEmail(email, firstName).catch((e) =>
      console.error("[onboarding] welcome email failed:", e instanceof Error ? e.message : e),
    );
  }
  const { notify } = await import("@/lib/notifications");
  void notify({
    userId:    user.id,
    type:      "system",
    title:     "You're all set up",
    body:      "Connect a bank to start tracking transactions, or jump in and build your first budget.",
    actionUrl: "/app/accounts",
  });

  revalidatePath("/app");
  return {};
}

"use server";

import { cookies, headers } from "next/headers";
import { z } from "zod";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { rateLimitKv } from "@/lib/rate-limit";
import { getEnvAsync } from "@/lib/cf-context";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { submitCoachApplication } from "@/lib/coach/applications";
import { REFERRAL_COOKIE } from "@/lib/referrals";
import { signupsEnabled, SIGNUPS_CLOSED_MESSAGE } from "@/lib/signups";
import { BUDGET_METHODS } from "@/lib/budget-methods/types";
import {
  sendCoachApplicationReceivedEmail,
  sendAdminCoachApplicationEmail,
} from "@/lib/email";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coaches.apply.actions" });
import {
  TERMS_VERSION,
  PRIVACY_VERSION,
  COACH_AGREEMENT_VERSION,
} from "@/lib/legal/versions";
import {
  TERMS_CONTENT_HASH,
  PRIVACY_CONTENT_HASH,
  COACH_AGREEMENT_CONTENT_HASH,
} from "@/lib/legal/content";

const acceptedFlag = z
  .unknown()
  .refine((v) => v === "on" || v === "true" || v === true, {
    message: "You must accept all three agreements to sign up as a coach.",
  });

const SignupSchema = z.object({
  email:                z.string().email().max(254),
  fullName:             z.string().trim().min(2).max(120),
  practiceDescription:  z.string().trim().min(20, {
    message: "Please describe how you help people with money (at least 20 characters).",
  }).max(1000),
  // Both methodology questions are OPTIONAL — they pre-configure
  // coach_settings on approval and never block the application.
  // "not_sure" maps to NULL (= no preference recorded).
  preferredBudgetMethod: z.enum([...BUDGET_METHODS, "not_sure"]).optional(),
  clientChoice:          z.enum(["same", "choice"]).optional(),
  acceptTerms:          acceptedFlag,
  acceptPrivacy:        acceptedFlag,
  acceptCoachAgreement: acceptedFlag,
  captchaToken:         z.string().max(2048).optional(),
});

export type CoachApplyResult =
  | { ok: true }
  | { ok: false; error: string };

export async function submitCoachApplyForm(formData: FormData): Promise<CoachApplyResult> {
  // Pre-launch: coach account creation is closed in production.
  if (!signupsEnabled()) return { ok: false, error: SIGNUPS_CLOSED_MESSAGE };

  const headersList = await headers();
  const ip =
    headersList.get("cf-connecting-ip") ??
    headersList.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const ua = headersList.get("user-agent")?.slice(0, 512) ?? null;

  const env = await getEnvAsync();
  const ipLimit = await rateLimitKv(env.KV_CACHE, `coach-apply:ip:${ip}`, 3, 24 * 60 * 60 * 1000);
  if (!ipLimit.allowed) {
    return { ok: false, error: "Too many signups from this network. Try again tomorrow." };
  }

  const parsed = SignupSchema.safeParse({
    email:               formData.get("email"),
    fullName:            formData.get("fullName"),
    practiceDescription: formData.get("practiceDescription"),
    preferredBudgetMethod: formData.get("preferredBudgetMethod") ?? undefined,
    clientChoice:          formData.get("clientChoice") ?? undefined,
    acceptTerms:         formData.get("acceptTerms"),
    acceptPrivacy:       formData.get("acceptPrivacy"),
    acceptCoachAgreement: formData.get("acceptCoachAgreement"),
    captchaToken:        formData.get("captchaToken") ?? undefined,
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid form input." };
  }

  const captcha = await verifyTurnstileToken(parsed.data.captchaToken, env.TURNSTILE_SECRET_KEY, ip);
  if (!captcha.ok) {
    return { ok: false, error: captcha.error };
  }

  // Per-email cap: 1 signup per email per week.
  const emailKey = parsed.data.email.toLowerCase();
  const emailLimit = await rateLimitKv(env.KV_CACHE, `coach-apply:email:${emailKey}`, 1, 7 * 24 * 60 * 60 * 1000);
  if (!emailLimit.allowed) {
    return { ok: false, error: "An account for that email was already created. Check your inbox or sign in." };
  }

  const acceptedAt = new Date().toISOString();

  const result = await submitCoachApplication({
    email:               parsed.data.email,
    fullName:            parsed.data.fullName,
    practiceDescription: parsed.data.practiceDescription,
    preferredBudgetMethod:
      parsed.data.preferredBudgetMethod && parsed.data.preferredBudgetMethod !== "not_sure"
        ? parsed.data.preferredBudgetMethod
        : null,
    preferredAllowClientChoice:
      parsed.data.clientChoice === undefined ? null : parsed.data.clientChoice === "choice",
    acceptance: {
      termsVersion:          TERMS_VERSION,
      privacyVersion:        PRIVACY_VERSION,
      coachAgreementVersion: COACH_AGREEMENT_VERSION,
      acceptedAt,
      ip,
      ua,
      termsContentHash:          TERMS_CONTENT_HASH,
      privacyContentHash:        PRIVACY_CONTENT_HASH,
      coachAgreementContentHash: COACH_AGREEMENT_CONTENT_HASH,
    },
  });

  if (!result.ok || !result.userId) return { ok: false, error: result.error ?? "Could not create account." };

  // Coach-referral stamp (B2B twin of the completePostAuth consumer stamp) —
  // /r/coach/<code> parked the code in the shared HttpOnly `mic_ref` cookie;
  // consume it on a FRESH application only (no existing coach_profiles row —
  // an existing coach/applicant clicking another coach's link can't be
  // referred; the cookie is still cleared). Best-effort: the reward itself is
  // granted later by the Paddle webhook when the coach sub turns paid-active.
  try {
    const cookieStore = await cookies();
    const refCode = cookieStore.get(REFERRAL_COOKIE)?.value;
    if (refCode) {
      cookieStore.set(REFERRAL_COOKIE, "", { path: "/", maxAge: 0 });
      if (!result.existingStatus) {
        const { recordPendingCoachReferral } = await import("@/lib/coach/referrals");
        await recordPendingCoachReferral(env, { code: refCode, refereeUserId: result.userId });
      }
    }
  } catch (err) {
    log.error("coach_referral_stamp_failed", { userId: result.userId, err });
  }

  if (result.alreadyExists && result.existingStatus) {
    if (result.existingStatus === "pending") {
      return { ok: false, error: "Your application is already under review. We'll email you within 2 business days." };
    }
    if (result.existingStatus === "approved") {
      return { ok: false, error: "You're already approved as a coach. Sign in at /login to access your dashboard." };
    }
    if (result.existingStatus === "rejected") {
      return { ok: false, error: "We have a previous application on file. Please email us directly to discuss." };
    }
  }

  const cfCtx = await getCloudflareContext({ async: true });

  const applicationReceived = sendCoachApplicationReceivedEmail({
    email:     parsed.data.email,
    coachName: parsed.data.fullName,
  }).catch((e) => log.error("application_received_email_failed", { err: e }));

  const adminNotification = sendAdminCoachApplicationEmail({
    applicantName:       parsed.data.fullName,
    applicantEmail:      parsed.data.email,
    practiceDescription: parsed.data.practiceDescription,
  }).catch((e) => log.error("admin_coach_application_email_failed", { err: e }));

  if (cfCtx.ctx?.waitUntil) {
    cfCtx.ctx.waitUntil(applicationReceived);
    cfCtx.ctx.waitUntil(adminNotification);
  }

  const auditSubmitted = auditAction({
    userId:       result.userId,
    action:       "coach.application_submitted",
    resourceType: "coach_application",
    resourceId:   result.userId,
    success:      true,
    metadata:     { ip },
  });
  const auditTerms = auditAction({
    userId:       result.userId,
    action:       "legal.terms_accepted",
    resourceType: "profile",
    resourceId:   result.userId,
    success:      true,
    metadata:     { version: TERMS_VERSION, content_hash: TERMS_CONTENT_HASH, accepted_at: acceptedAt, ip, ua, surface: "coach_signup" },
  });
  const auditPrivacy = auditAction({
    userId:       result.userId,
    action:       "legal.privacy_accepted",
    resourceType: "profile",
    resourceId:   result.userId,
    success:      true,
    metadata:     { version: PRIVACY_VERSION, content_hash: PRIVACY_CONTENT_HASH, accepted_at: acceptedAt, ip, ua, surface: "coach_signup" },
  });
  const auditCoachAgr = auditAction({
    userId:       result.userId,
    action:       "legal.coach_agreement_accepted",
    resourceType: "profile",
    resourceId:   result.userId,
    success:      true,
    metadata:     { version: COACH_AGREEMENT_VERSION, content_hash: COACH_AGREEMENT_CONTENT_HASH, accepted_at: acceptedAt, ip, ua, surface: "coach_signup" },
  });
  if (cfCtx.ctx?.waitUntil) {
    cfCtx.ctx.waitUntil(auditSubmitted);
    cfCtx.ctx.waitUntil(auditTerms);
    cfCtx.ctx.waitUntil(auditPrivacy);
    cfCtx.ctx.waitUntil(auditCoachAgr);
  }

  return { ok: true };
}

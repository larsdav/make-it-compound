"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { rateLimitKv } from "@/lib/rate-limit";
import { getEnvAsync } from "@/lib/cf-context";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { submitCoachApplication, approveCoachApplication } from "@/lib/coach/applications";
import { sendCoachApprovedEmail } from "@/lib/email";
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
  acceptTerms:          acceptedFlag,
  acceptPrivacy:        acceptedFlag,
  acceptCoachAgreement: acceptedFlag,
  captchaToken:         z.string().max(2048).optional(),
});

export type CoachApplyResult =
  | { ok: true }
  | { ok: false; error: string };

export async function submitCoachApplyForm(formData: FormData): Promise<CoachApplyResult> {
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
    email:                formData.get("email"),
    fullName:             formData.get("fullName"),
    acceptTerms:          formData.get("acceptTerms"),
    acceptPrivacy:        formData.get("acceptPrivacy"),
    acceptCoachAgreement: formData.get("acceptCoachAgreement"),
    captchaToken:         formData.get("captchaToken") ?? undefined,
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid form input." };
  }

  const captcha = await verifyTurnstileToken(parsed.data.captchaToken, env.TURNSTILE_SECRET_KEY, ip);
  if (!captcha.ok) {
    return { ok: false, error: captcha.error };
  }

  // Per-email cap: 1 signup per email per week. Protects NAT'd networks
  // (school, office) where the IP-only limit would lock out unrelated
  // legitimate signups, and slows targeted account-takeover attempts.
  const emailKey = parsed.data.email.toLowerCase();
  const emailLimit = await rateLimitKv(env.KV_CACHE, `coach-apply:email:${emailKey}`, 1, 7 * 24 * 60 * 60 * 1000);
  if (!emailLimit.allowed) {
    return { ok: false, error: "An account for that email was already created. Check your inbox or sign in." };
  }

  const acceptedAt = new Date().toISOString();

  const result = await submitCoachApplication({
    email:    parsed.data.email,
    fullName: parsed.data.fullName,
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

  const approval = await approveCoachApplication(result.userId, result.userId);
  if (!approval.ok || !approval.connectionCode) {
    return { ok: false, error: approval.error ?? "Account created but setup failed. Email support." };
  }

  const cfCtx = await getCloudflareContext({ async: true });

  const welcome = sendCoachApprovedEmail({
    email:          parsed.data.email,
    coachName:      parsed.data.fullName,
    connectionCode: approval.connectionCode,
  }).catch((e) =>
    log.error("welcome_email_failed", { err: e }),
  );
  if (cfCtx.ctx?.waitUntil) cfCtx.ctx.waitUntil(welcome);

  const auditSignup = auditAction({
    userId:       result.userId,
    action:       "coach.signup",
    resourceType: "coach_profile",
    resourceId:   result.userId,
    success:      true,
    // Don't store the raw connection code in audit metadata — a leaked audit
    // dump would otherwise allow connecting to coach accounts. The code is
    // already persisted on profiles.coach_connection_code where the coach
    // can fetch it themselves.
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
    cfCtx.ctx.waitUntil(auditSignup);
    cfCtx.ctx.waitUntil(auditTerms);
    cfCtx.ctx.waitUntil(auditPrivacy);
    cfCtx.ctx.waitUntil(auditCoachAgr);
  }

  return { ok: true };
}

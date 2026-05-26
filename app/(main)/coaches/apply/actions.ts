"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { rateLimit } from "@/lib/rate-limit";
import { submitCoachApplication, approveCoachApplication } from "@/lib/coach/applications";
import {
  sendCoachApprovedEmail,
  sendCoachApplicationAdminNotice,
} from "@/lib/email";
import { auditAction } from "@/lib/audit";
import {
  TERMS_VERSION,
  PRIVACY_VERSION,
  COACH_AGREEMENT_VERSION,
} from "@/lib/legal/versions";

// Checkbox `value="on"` is the browser default; absent checkbox = null on
// FormData.get(). Treat "on" / "true" / true as accepted; anything else
// (including null from an unchecked box) fails with a clear message.
const acceptedFlag = z
  .unknown()
  .refine((v) => v === "on" || v === "true" || v === true, {
    message: "You must accept all three agreements to sign up as a coach.",
  });

const ApplicationSchema = z.object({
  email:                 z.string().email().max(254),
  fullName:              z.string().trim().min(2).max(120),
  website:               z.string().trim().max(300).optional().nullable(),
  background:            z.string().trim().min(20).max(4000),
  motivation:            z.string().trim().min(20).max(4000),
  existingClientCount:   z.coerce.number().int().min(0).max(10_000),
  acceptTerms:           acceptedFlag,
  acceptPrivacy:         acceptedFlag,
  acceptCoachAgreement:  acceptedFlag,
});

export type CoachApplyResult =
  | { ok: true }
  | { ok: false; error: string };

export async function submitCoachApplyForm(formData: FormData): Promise<CoachApplyResult> {
  // ── Rate limit: 3 applications per IP per 24 hours. The bucket key uses
  // the client IP — Cloudflare's `cf-connecting-ip` header is authoritative
  // in our deployment; fall back to forwarded-for so local dev still works.
  const headersList = await headers();
  const ip =
    headersList.get("cf-connecting-ip") ??
    headersList.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const limit = rateLimit(`coach-apply:${ip}`, 3, 24 * 60 * 60 * 1000);
  if (!limit.allowed) {
    return { ok: false, error: "Too many applications from this network. Try again tomorrow." };
  }

  const parsed = ApplicationSchema.safeParse({
    email:                formData.get("email"),
    fullName:             formData.get("fullName"),
    website:              formData.get("website"),
    background:           formData.get("background"),
    motivation:           formData.get("motivation"),
    existingClientCount:  formData.get("existingClientCount"),
    acceptTerms:          formData.get("acceptTerms"),
    acceptPrivacy:        formData.get("acceptPrivacy"),
    acceptCoachAgreement: formData.get("acceptCoachAgreement"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid form input." };
  }

  // Stamp the acceptance against the server clock (NOT the client's),
  // and against the versions currently in code at submit time. If the
  // versions bump between page-render and submit, we record the newer
  // version — which is what we want, since the user is by definition
  // accepting whatever is currently published.
  const acceptedAt = new Date().toISOString();

  const result = await submitCoachApplication({
    email:               parsed.data.email,
    fullName:            parsed.data.fullName,
    website:             parsed.data.website?.trim() || null,
    background:          parsed.data.background,
    motivation:          parsed.data.motivation,
    existingClientCount: parsed.data.existingClientCount,
    acceptance: {
      termsVersion:          TERMS_VERSION,
      privacyVersion:        PRIVACY_VERSION,
      coachAgreementVersion: COACH_AGREEMENT_VERSION,
      acceptedAt,
    },
  });

  if (!result.ok || !result.userId) return { ok: false, error: result.error ?? "Could not submit signup." };

  // Self-serve: every signup is auto-approved. The application_data still
  // gets stored so admins can audit who signed up + why later. Admin retains
  // the ability to suspend/revoke via /admin/applications if needed.
  const approval = await approveCoachApplication(result.userId, result.userId);
  if (!approval.ok || !approval.connectionCode) {
    return { ok: false, error: approval.error ?? "Signup approved but coach setup failed. Email support." };
  }

  // Welcome email — includes coach code + CTA to /coach/onboarding to pick
  // a plan. Wrapped in ctx.waitUntil so the Resend call survives the
  // Server Action returning; without it, CF Workers kills the floating
  // promise before the API request lands and no email is sent.
  const cfCtx = await getCloudflareContext({ async: true });
  const welcome = sendCoachApprovedEmail({
    email:          parsed.data.email,
    coachName:      parsed.data.fullName,
    connectionCode: approval.connectionCode,
  }).catch((e) =>
    console.error("[coach-apply] welcome email failed:", e instanceof Error ? e.message : e),
  );
  if (cfCtx.ctx?.waitUntil) cfCtx.ctx.waitUntil(welcome);

  // Notify admin so we can monitor signups (no approval action required).
  const adminEmail = process.env.ADMIN_ALERT_EMAIL ?? process.env.ADMIN_EMAIL;
  if (adminEmail) {
    const adminNotice = sendCoachApplicationAdminNotice({
      adminEmail,
      applicantName:  parsed.data.fullName,
      applicantEmail: parsed.data.email,
      background:     parsed.data.background,
      motivation:     parsed.data.motivation,
    }).catch((e) => console.error("[coach-apply] admin notice failed:", e instanceof Error ? e.message : e));
    if (cfCtx.ctx?.waitUntil) cfCtx.ctx.waitUntil(adminNotice);
  }

  const auditSubmitted = auditAction({
    userId:       result.userId,
    action:       "coach.application_submitted",
    resourceType: "coach_application",
    resourceId:   result.userId,
    success:      true,
    metadata:     { existing_client_count: parsed.data.existingClientCount, ip, self_serve: true },
  });
  const auditApproved = auditAction({
    userId:       result.userId,
    action:       "coach.application_approved",
    resourceType: "coach_application",
    resourceId:   result.userId,
    success:      true,
    metadata:     { self_serve: true, connection_code: approval.connectionCode },
  });
  // Tamper-evident proof of legal acceptance. The profiles row carries the
  // durable timestamp + version; these audit entries link them into the
  // hash-chained log so a regulator can verify the row wasn't backdated.
  const auditTerms = auditAction({
    userId:       result.userId,
    action:       "legal.terms_accepted",
    resourceType: "profile",
    resourceId:   result.userId,
    success:      true,
    metadata:     { version: TERMS_VERSION, accepted_at: acceptedAt, ip, surface: "coach_apply" },
  });
  const auditPrivacy = auditAction({
    userId:       result.userId,
    action:       "legal.privacy_accepted",
    resourceType: "profile",
    resourceId:   result.userId,
    success:      true,
    metadata:     { version: PRIVACY_VERSION, accepted_at: acceptedAt, ip, surface: "coach_apply" },
  });
  const auditCoachAgr = auditAction({
    userId:       result.userId,
    action:       "legal.coach_agreement_accepted",
    resourceType: "profile",
    resourceId:   result.userId,
    success:      true,
    metadata:     { version: COACH_AGREEMENT_VERSION, accepted_at: acceptedAt, ip, surface: "coach_apply" },
  });
  if (cfCtx.ctx?.waitUntil) {
    cfCtx.ctx.waitUntil(auditSubmitted);
    cfCtx.ctx.waitUntil(auditApproved);
    cfCtx.ctx.waitUntil(auditTerms);
    cfCtx.ctx.waitUntil(auditPrivacy);
    cfCtx.ctx.waitUntil(auditCoachAgr);
  }

  return { ok: true };
}

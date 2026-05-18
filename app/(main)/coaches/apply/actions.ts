"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { rateLimit } from "@/lib/rate-limit";
import { submitCoachApplication } from "@/lib/coach/applications";
import {
  sendCoachApplicationReceivedEmail,
  sendCoachApplicationAdminNotice,
} from "@/lib/email";
import { auditAction } from "@/lib/audit";

const ApplicationSchema = z.object({
  email:               z.string().email().max(254),
  fullName:            z.string().trim().min(2).max(120),
  website:             z.string().trim().max(300).optional().nullable(),
  background:          z.string().trim().min(20).max(4000),
  motivation:          z.string().trim().min(20).max(4000),
  existingClientCount: z.coerce.number().int().min(0).max(10_000),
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
    email:               formData.get("email"),
    fullName:            formData.get("fullName"),
    website:             formData.get("website"),
    background:          formData.get("background"),
    motivation:          formData.get("motivation"),
    existingClientCount: formData.get("existingClientCount"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid form input." };
  }

  const result = await submitCoachApplication({
    email:               parsed.data.email,
    fullName:            parsed.data.fullName,
    website:             parsed.data.website?.trim() || null,
    background:          parsed.data.background,
    motivation:          parsed.data.motivation,
    existingClientCount: parsed.data.existingClientCount,
  });

  if (!result.ok) return { ok: false, error: result.error ?? "Could not submit application." };

  // Fire off confirmation + admin-notice emails — failures are logged but
  // do not block success because the row is already in the DB.
  void sendCoachApplicationReceivedEmail(parsed.data.email, parsed.data.fullName).catch((e) =>
    console.error("[coach-apply] applicant email failed:", e instanceof Error ? e.message : e),
  );
  const adminEmail = process.env.ADMIN_ALERT_EMAIL ?? process.env.ADMIN_EMAIL;
  if (adminEmail) {
    void sendCoachApplicationAdminNotice({
      adminEmail,
      applicantName:  parsed.data.fullName,
      applicantEmail: parsed.data.email,
      background:     parsed.data.background,
      motivation:     parsed.data.motivation,
    }).catch((e) => console.error("[coach-apply] admin email failed:", e instanceof Error ? e.message : e));
  }

  void auditAction({
    userId:       result.userId ?? null,
    action:       "coach.application_submitted",
    resourceType: "coach_application",
    resourceId:   result.userId,
    success:      true,
    metadata:     { existing_client_count: parsed.data.existingClientCount, ip },
  });

  return { ok: true };
}

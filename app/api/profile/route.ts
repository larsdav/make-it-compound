/**
 * /api/profile
 *
 *   GET   — current user's profile (no avatar binary; uses avatar_r2_key)
 *   PATCH — update name / household / income / notification prefs
 *
 * Email is intentionally read-only here — change requires Supabase Auth
 * email-change flow (which sends a verification email). Avatar upload
 * lives at /api/profile/avatar.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateProfileCache } from "@/lib/subscription";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { r2Url } from "@/lib/r2-public-url";

const log = logger.child({ module: "api.profile" });

interface ProfileRow {
  id:                       string;
  full_name:                string | null;
  role:                     string;
  household_size:           number | null;
  monthly_income_cents:     number | null;
  pretax_401k_cents:        number | null;
  pretax_match_cents:       number | null;
  pretax_hsa_cents:         number | null;
  gross_income_cents:       number | null;
  avatar_r2_key:            string | null;
  preferred_timezone:       string | null;
  notification_prefs:       string;
  onboarding_completed_at:  string | null;
  coach_connection_code:    string | null;
  created_at:               string;
  updated_at:               string;
}

function safeParseJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return {}; }
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT id, full_name, role, household_size, monthly_income_cents,
              pretax_401k_cents, pretax_match_cents, pretax_hsa_cents, gross_income_cents,
              avatar_r2_key, preferred_timezone, notification_prefs, onboarding_completed_at,
              coach_connection_code, created_at, updated_at
       FROM profiles WHERE id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<ProfileRow>();

  if (!row) return notFound("Profile not found");

  return NextResponse.json({
    id:                    row.id,
    email:                 user.email,
    fullName:              row.full_name,
    role:                  row.role,
    householdSize:         row.household_size,
    monthlyIncomeCents:    row.monthly_income_cents,
    pretax401kCents:       row.pretax_401k_cents,
    pretaxMatchCents:      row.pretax_match_cents,
    pretaxHsaCents:        row.pretax_hsa_cents,
    grossIncomeCents:      row.gross_income_cents,
    avatarUrl:             row.avatar_r2_key ? r2Url(row.avatar_r2_key) : null,
    preferredTimezone:     row.preferred_timezone,
    notificationPrefs:     safeParseJson(row.notification_prefs),
    onboardingCompletedAt: row.onboarding_completed_at,
    coachConnectionCode:   row.coach_connection_code,
    createdAt:             row.created_at,
    updatedAt:             row.updated_at,
  });
}

const patchSchema = z.object({
  fullName:           z.string().max(100).nullable().optional(),
  householdSize:      z.number().int().min(1).max(20).nullable().optional(),
  monthlyIncomeCents: z.number().int().min(0).max(999_999_999_00).nullable().optional(),
  pretax401kCents:    z.number().int().min(0).max(999_999_999_00).nullable().optional(),
  pretaxMatchCents:   z.number().int().min(0).max(999_999_999_00).nullable().optional(),
  pretaxHsaCents:     z.number().int().min(0).max(999_999_999_00).nullable().optional(),
  grossIncomeCents:   z.number().int().min(0).max(999_999_999_00).nullable().optional(),
  // Bounded — the whole map is JSON-serialized into a single profiles column
  // and read on every authenticated request via the KV cache; cap key count +
  // length so a caller can't bloat the row / blow the cache value limit.
  notificationPrefs:  z.record(z.string().max(60), z.boolean())
                        .refine((v) => Object.keys(v).length <= 50, { message: "Too many notification keys" })
                        .optional(),
  // IANA timezone — drives month boundaries + push quiet hours. Validated
  // against Intl so an unknown zone can't poison date math downstream.
  preferredTimezone:  z.string().max(64).nullable().optional().refine(
    (tz) => {
      if (tz === null || tz === undefined) return true;
      try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
    },
    { message: "Unknown timezone" },
  ),
});

const COLUMN_BY_KEY: Record<keyof z.infer<typeof patchSchema>, string> = {
  fullName:           "full_name",
  householdSize:      "household_size",
  monthlyIncomeCents: "monthly_income_cents",
  pretax401kCents:    "pretax_401k_cents",
  pretaxMatchCents:   "pretax_match_cents",
  pretaxHsaCents:     "pretax_hsa_cents",
  grossIncomeCents:   "gross_income_cents",
  notificationPrefs:  "notification_prefs",
  preferredTimezone:  "preferred_timezone",
};

export async function PATCH(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const entries = Object.entries(parsed.data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return badRequest("At least one field is required");

  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [k, v] of entries) {
    sets.push(`${COLUMN_BY_KEY[k as keyof typeof COLUMN_BY_KEY]} = ?`);
    args.push(k === "notificationPrefs" ? JSON.stringify(v) : v ?? null);
  }
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  args.push(user.id);

  const env = await getEnvAsync();
  try {
    await env.DB_CORE
      .prepare(`UPDATE profiles SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...args)
      .run();
  } catch (err) {
    log.error("patch_failed", { userId: user.id, fields: entries.map(([k]) => k), err });
    return serverError();
  }

  // Several edited columns (full_name, preferred_timezone) live in the cached
  // profile — bust so the change is reflected on the next request.
  await invalidateProfileCache(env.KV_CACHE, user.id);

  void auditAction({
    userId: user.id, action: "profile.update", resourceType: "profile", resourceId: user.id, success: true,
    metadata: { fields: entries.map(([k]) => k) },
  });
  return NextResponse.json({ ok: true });
}

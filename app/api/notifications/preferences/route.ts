/**
 * GET    /api/notifications/preferences — read the caller's prefs (creates
 *                                          a default row if none exists).
 * PATCH  /api/notifications/preferences — update one or more fields.
 *
 * `notification_preferences` is the canonical source for email cadence and
 * unsubscribe state. The unsubscribe link in every nudge writes to the
 * same row via /api/notifications/unsubscribe.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest } from "@/lib/api-error";

interface PrefsRow {
  nudges_enabled:               number;
  nudge_frequency:              string;
  preferred_day:                string;
  email_wins_enabled:           number;
  email_monthly_report_enabled: number;
}

const DEFAULTS: PrefsRow = {
  nudges_enabled:               1,
  nudge_frequency:              "weekly",
  preferred_day:                "wednesday",
  email_wins_enabled:           1,
  email_monthly_report_enabled: 1,
};

function shape(row: PrefsRow) {
  return {
    nudgesEnabled:             !!row.nudges_enabled,
    nudgeFrequency:            row.nudge_frequency as "weekly" | "biweekly" | "off",
    preferredDay:              row.preferred_day,
    emailWinsEnabled:          !!row.email_wins_enabled,
    emailMonthlyReportEnabled: !!row.email_monthly_report_enabled,
  };
}

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT nudges_enabled, nudge_frequency, preferred_day,
              email_wins_enabled, email_monthly_report_enabled
       FROM notification_preferences WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<PrefsRow>();

  return NextResponse.json(shape(row ?? DEFAULTS));
}

const PatchSchema = z.object({
  nudgesEnabled:             z.boolean().optional(),
  nudgeFrequency:            z.enum(["weekly", "biweekly", "off"]).optional(),
  preferredDay:              z.string().regex(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/).optional(),
  emailWinsEnabled:          z.boolean().optional(),
  emailMonthlyReportEnabled: z.boolean().optional(),
});

export async function PATCH(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const body = PatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();

  // Upsert: insert a defaults row if none exists, then apply the patch.
  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_preferences (id, user_id) VALUES (?, ?)
       ON CONFLICT(user_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), user.id)
    .run();

  const sets: string[] = [];
  const vals: Array<string | number> = [];
  const d = body.data;
  if (d.nudgesEnabled             !== undefined) { sets.push("nudges_enabled = ?");               vals.push(d.nudgesEnabled ? 1 : 0); }
  if (d.nudgeFrequency            !== undefined) { sets.push("nudge_frequency = ?");              vals.push(d.nudgeFrequency); }
  if (d.preferredDay              !== undefined) { sets.push("preferred_day = ?");                vals.push(d.preferredDay); }
  if (d.emailWinsEnabled          !== undefined) { sets.push("email_wins_enabled = ?");           vals.push(d.emailWinsEnabled ? 1 : 0); }
  if (d.emailMonthlyReportEnabled !== undefined) { sets.push("email_monthly_report_enabled = ?"); vals.push(d.emailMonthlyReportEnabled ? 1 : 0); }

  if (sets.length > 0) {
    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    await env.DB_CORE
      .prepare(`UPDATE notification_preferences SET ${sets.join(", ")} WHERE user_id = ?`)
      .bind(...vals, user.id)
      .run();
  }

  const row = await env.DB_CORE
    .prepare(
      `SELECT nudges_enabled, nudge_frequency, preferred_day,
              email_wins_enabled, email_monthly_report_enabled
       FROM notification_preferences WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<PrefsRow>();

  return NextResponse.json(shape(row ?? DEFAULTS));
}

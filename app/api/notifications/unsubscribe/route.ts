/**
 * GET /api/notifications/unsubscribe?token=<userId.sig>&type=<kind>
 *
 * One-click unsubscribe — NO auth. The token is an HMAC of `userId:type`
 * signed with DATA_ENCRYPTION_KEY (see lib/unsub-token.ts). On valid sig,
 * flips the matching `notification_preferences` column and 302's to
 * /unsubscribed?type=<type>.
 *
 * Unknown / tampered tokens get a 404 — no enumeration.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { notFound } from "@/lib/api-error";
import { verifyUnsubToken, type UnsubKind } from "@/lib/unsub-token";

const QuerySchema = z.object({
  token: z.string().min(10),
  type:  z.enum(["nudge", "wins", "monthly_report", "all"]),
});

export async function GET(req: NextRequest) {
  const parsed = QuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return notFound();

  const { token, type } = parsed.data;
  const userId = await verifyUnsubToken(token, type as UnsubKind);
  if (!userId) return notFound();

  const env = await getEnvAsync();
  const cols: string[] = [];
  if (type === "nudge"          || type === "all") cols.push("nudges_enabled = 0");
  if (type === "wins"           || type === "all") cols.push("email_wins_enabled = 0");
  if (type === "monthly_report" || type === "all") cols.push("email_monthly_report_enabled = 0");

  // Upsert: if no prefs row exists yet, create one fully disabled for the
  // requested kind. Otherwise patch in place.
  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_preferences
         (id, user_id, nudges_enabled, email_wins_enabled, email_monthly_report_enabled)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET ${cols.join(", ")},
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      type === "nudge"          || type === "all" ? 0 : 1,
      type === "wins"           || type === "all" ? 0 : 1,
      type === "monthly_report" || type === "all" ? 0 : 1,
    )
    .run();

  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
  return NextResponse.redirect(`${origin}/unsubscribed?type=${type}`);
}

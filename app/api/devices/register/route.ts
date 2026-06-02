/**
 * POST /api/devices/register
 *
 * Mobile clients call this on launch and whenever FCM/APNs hands them a
 * new token. Body: `{ platform: "ios"|"android", token, appVersion? }`.
 * Upserts into `device_tokens` keyed by (user_id, platform, token);
 * bumps `last_seen_at` on duplicate.
 *
 * Web never calls this. Token format isn't validated server-side beyond
 * a length cap — FCM accepts a wide range and platform quirks can shift.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest } from "@/lib/api-error";

const BodySchema = z.object({
  platform:   z.enum(["ios", "android"]),
  token:      z.string().min(8).max(4096),
  appVersion: z.string().max(32).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);

  const env = await getEnvAsync();
  const { platform, token, appVersion } = parsed.data;

  await env.DB_CORE
    .prepare(
      `INSERT INTO device_tokens (id, user_id, platform, token, app_version)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, platform, token) DO UPDATE SET
         app_version  = excluded.app_version,
         last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), user.id, platform, token, appVersion ?? null)
    .run();

  return NextResponse.json({ ok: true });
}

/**
 * POST /api/devices/register
 *
 * Mobile clients call this on launch and whenever FCM/APNs hands them a
 * new token. Body: `{ platform: "ios"|"android", token, appVersion? }`.
 * Upserts into `device_tokens` keyed by (user_id, platform, token);
 * bumps `last_seen_at` on duplicate. First REAPS the same token from any
 * OTHER user (a token is a per-install id — ownership is exclusive), so a
 * shared/handed-down device can't leak the prior user's push content.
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

  // A push token is a per-INSTALL identifier, so its ownership must be
  // EXCLUSIVE. device_tokens is keyed UNIQUE(user_id, platform, token), so the
  // same FCM/APNs token registered under a new user would otherwise create a
  // SECOND row and live under two accounts at once — on a shared or handed-down
  // phone that leaks the prior user's push content (budget/anomaly/coach
  // messages) to whoever now holds the device. Reassign the token to the caller
  // by reaping every OTHER user's row for it before the upsert (mirror of
  // push_subscriptions' endpoint-reassign in lib/push/subscriptions.ts). NOT
  // scoped by platform — the leak is per physical token. Atomic batch so the
  // reap and the claim can never half-apply.
  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(`DELETE FROM device_tokens WHERE token = ? AND user_id <> ?`)
      .bind(token, user.id),
    env.DB_CORE
      .prepare(
        `INSERT INTO device_tokens (id, user_id, platform, token, app_version)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, platform, token) DO UPDATE SET
           app_version  = excluded.app_version,
           last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .bind(crypto.randomUUID(), user.id, platform, token, appVersion ?? null),
  ]);

  return NextResponse.json({ ok: true });
}

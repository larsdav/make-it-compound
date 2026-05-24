/**
 * POST /api/devices/unregister
 *
 * Mobile clients call this on logout, on user-initiated "stop notifying
 * me on this device", or when the OS reports the token as no longer valid.
 * Body: `{ token }`. Deletes the row for (caller, token) across both
 * platforms — token strings are unique enough that platform is redundant.
 *
 * Idempotent: returns ok even when the row is already gone.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest } from "@/lib/api-error";

const BodySchema = z.object({
  token: z.string().min(8).max(4096),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);

  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(`DELETE FROM device_tokens WHERE user_id = ? AND token = ?`)
    .bind(user.id, parsed.data.token)
    .run();

  return NextResponse.json({ ok: true });
}

"use server";

/**
 * Live session mode — coach side (2026-06-12).
 *
 * The coach pushes an allowlisted /app screen to the connected client's
 * open tabs (NotificationHub `session_nav` broadcast). View-state ONLY —
 * never data; the coach zone stays read-only on client data. Rate-limited
 * so a stuck button can't spam the client.
 */

import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess } from "@/lib/coach/access";
import { pushSessionNav } from "@/lib/realtime";
import { rateLimitKv } from "@/lib/rate-limit";
import { auditAction } from "@/lib/audit";
import { SESSION_NAV_TARGETS } from "@/lib/coach/session-nav";

type Result = { ok: true } | { ok: false; error: string };

const InputSchema = z.object({
  customerId: z.string().uuid(),
  path:       z.string(),
});

export async function pushSessionNavAction(input: {
  customerId: string;
  path:       string;
}): Promise<Result> {
  const parsed = InputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input" };
  if (!SESSION_NAV_TARGETS.some((t) => t.path === parsed.data.path)) {
    return { ok: false, error: "That screen can't be pushed to a client." };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, parsed.data.customerId);
  if (!access.ok)           return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only" };

  const env = await getEnvAsync();
  const rl = await rateLimitKv(env.KV_CACHE, `session-nav:${user.id}`, 30, 60_000);
  if (!rl.allowed) return { ok: false, error: "Slow down — too many screen pushes." };

  const coachRow = await env.DB_CORE
    .prepare("SELECT display_name FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ display_name: string | null }>()
    .catch(() => null);

  await pushSessionNav(parsed.data.customerId, parsed.data.path, coachRow?.display_name ?? null);

  void auditAction({
    userId:       user.id,
    action:       "coach.session_nav_pushed",
    resourceType: "client",
    resourceId:   parsed.data.customerId,
    success:      true,
    metadata:     { path: parsed.data.path },
  });

  return { ok: true };
}

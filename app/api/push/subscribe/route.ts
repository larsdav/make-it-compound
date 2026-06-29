/**
 * POST   /api/push/subscribe   — store (or refresh) a Web Push subscription.
 * DELETE /api/push/subscribe   — remove one by endpoint (user unsubscribed).
 *
 * The browser's PushManager.subscribe() returns a PushSubscription whose
 * .toJSON() is `{ endpoint, keys: { p256dh, auth } }` — that's the body shape.
 * user_id always comes from the verified session (getApiUser), never the body.
 * Subscriptions live in compound-notifs alongside the notifications they fan
 * out to; see lib/push/subscriptions.ts + migration 0058.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest } from "@/lib/api-error";
import { savePushSubscription, removePushSubscription } from "@/lib/push/subscriptions";
import { isAllowedPushEndpoint } from "@/lib/push/web-push";
import { auditAction } from "@/lib/audit";

const SubscribeSchema = z.object({
  // SSRF guard: the worker later fetches this endpoint, so reject anything that
  // isn't an HTTPS URL on a known push service (FCM/Mozilla/Apple/WNS).
  endpoint: z.string().url().max(1024).refine(isAllowedPushEndpoint, "Unsupported push endpoint"),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth:   z.string().min(1).max(256),
  }),
}).strict();

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = SubscribeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequest("Invalid subscription", parsed.error.issues);

  const env = await getEnvAsync();
  const ua = req.headers.get("user-agent")?.slice(0, 256) ?? null;
  await savePushSubscription(
    env.DB_NOTIFS,
    user.id,
    { endpoint: parsed.data.endpoint, p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth },
    ua,
  );

  await auditAction({ userId: user.id, action: "push.subscribed", resourceType: "user", success: true }).catch(() => {});
  return NextResponse.json({ ok: true });
}

const UnsubscribeSchema = z.object({ endpoint: z.string().url().max(1024) }).strict();

export async function DELETE(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = UnsubscribeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);

  const env = await getEnvAsync();
  await removePushSubscription(env.DB_NOTIFS, user.id, parsed.data.endpoint);

  await auditAction({ userId: user.id, action: "push.unsubscribed", resourceType: "user", success: true }).catch(() => {});
  return NextResponse.json({ ok: true });
}

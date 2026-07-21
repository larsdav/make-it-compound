/**
 * POST /api/analytics/event
 *
 * Client-emitted product analytics for the mobile app (web fires track()
 * server-side inside Server Actions; mobile has no server seam for purely
 * client interactions like screen views, so it posts here).
 *
 * Body: { event, metadata?, value? }. The event name is validated against
 * an explicit allowlist of CLIENT-emittable events — a client must never be
 * able to forge funnel/billing events that dashboards treat as
 * server-verified (e.g. `subscription_started`, `coach_approved`). The
 * userId always comes from the verified bearer token, never the body.
 *
 * Same privacy rules as lib/analytics/track.ts: no PII in metadata.
 * Fire-and-forget on the client; this route still 200s when the ANALYTICS
 * binding is absent.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { track, type CompoundEvent } from "@/lib/analytics/track";
import { unauthorized, badRequest, rateLimited } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";

/** Events a client is allowed to self-report. Server-verified events
 *  (billing, coach approval, plaid connects) stay server-emitted only. */
const CLIENT_EVENTS = [
  "onboarding_started",
  "onboarding_step_completed",
  "onboarding_skipped",
  "budget_viewed",
  "budget_category_edited",
  "transaction_categorized",
  "coach_directory_viewed",
  "coach_intro_booked",
  "health_score_viewed",
  "report_viewed",
  "insight_dismissed",
  // Mobile app lifecycle (Gap 12)
  "app_opened",
  "app_foregrounded",
  "push_notification_received",
  "push_notification_tapped",
  "dashboard_tab_switched",
  "review_prompted",
  // FIRE plan what-if levers (web + mobile; metadata.lever names the toggle).
  // The Phase-C scenario-engine go/no-go metric — keep client-emittable.
  "plan_whatif_used",
] as const satisfies readonly CompoundEvent[];

const BodySchema = z.object({
  event:    z.enum(CLIENT_EVENTS),
  metadata: z.record(z.string(), z.string().max(200)).optional(),
  value:    z.number().finite().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`analytics-event:${user.id}`, 60, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);

  const env = await getEnvAsync();
  track(env, parsed.data.event, {
    userId:   user.id,
    metadata: { ...parsed.data.metadata, surface: "mobile" },
    value:    parsed.data.value,
  });

  return NextResponse.json({ ok: true });
}

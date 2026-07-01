/**
 * POST /api/coach/booking-ingest
 *
 * Tier B of the bring-your-own-scheduler feature. When a client completes a
 * booking through the embedded scheduler (Calendly / Cal.com), their browser
 * forwards the widget's booking-success `postMessage` here. We set the coach's
 * next-session pointer + notify the coach.
 *
 * SECURITY: identity comes from the SESSION, not the body. We resolve the
 * caller's active `coach_connections` row server-side → that coach is the
 * notification target; the caller is the client. The request body carries only
 * advisory metadata (`provider`, `startTime`). A forged postMessage can at most
 * move the forger's OWN next-session pointer — bounded and low-impact.
 *
 * Mobile: plain REST, so a future RN WebView embed can POST here too (it
 * forwards the widget event via injected-JS onMessage rather than
 * window.postMessage). The coach notification already reaches mobile via
 * notify()'s FCM fanout.
 */

import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, badRequest, serverError } from "@/lib/api-error";
import { ingestBooking, type BookingSource } from "@/lib/mutations/coach-booking-ingest";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.booking-ingest" });

const bodySchema = z.object({
  provider:  z.enum(["calendly", "calcom"]),
  // Advisory only — validated + sanity-bounded inside ingestBooking.
  startTime: z.string().datetime().optional(),
});

const SOURCE: Record<"calendly" | "calcom", BookingSource> = {
  calendly: "calendly_embed",
  calcom:   "calcom_embed",
};

export async function POST(req: Request) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let parsed: z.infer<typeof bodySchema>;
  try {
    const json = await req.json();
    const result = bodySchema.safeParse(json);
    if (!result.success) return badRequest("Invalid booking payload", result.error.flatten());
    parsed = result.data;
  } catch {
    return badRequest("Invalid JSON body");
  }

  const env = await getEnvAsync();
  try {
    // Resolve (coach, client) from the SESSION — never the body.
    const connection = await env.DB_CORE
      .prepare(
        `SELECT cc.coach_id, p.full_name AS client_name
         FROM coach_connections cc
         LEFT JOIN profiles p ON p.id = cc.customer_id
         WHERE cc.customer_id = ? AND cc.status = 'active' LIMIT 1`,
      )
      .bind(user.id)
      .first<{ coach_id: string; client_name: string | null }>();

    if (!connection) return forbidden("No active coach connection");

    const res = await ingestBooking({
      coachId:    connection.coach_id,
      clientId:   user.id,
      clientName: connection.client_name,
      source:     SOURCE[parsed.provider],
      startTime:  parsed.startTime,
    });
    if (!res.ok) return serverError();

    return Response.json({ ok: true, pointerSet: res.pointerSet });
  } catch (err) {
    log.error("ingest_failed", { userId: user.id, err });
    return serverError();
  }
}

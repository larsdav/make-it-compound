/**
 * Client-side message thread REST mirror (the consumer's view of their
 * coach thread). Mobile clients are consumers, so this is the endpoint the
 * app's Messages screen consumes.
 *
 *   GET    /api/coach/messages  → thread with the client's active coach
 *   POST   /api/coach/messages  → client sends a message to their coach
 *   PATCH  /api/coach/messages  → mark the coach's messages read
 *
 * Mirrors the web Server Actions in `app/(app)/app/coach-messages.actions.ts`.
 * The coach id is ALWAYS resolved server-side from the active
 * coach_connections row — the client never passes a coach id.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { unauthorized, notFound, rateLimited, badRequest, serverError } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { listThread, MESSAGE_MAX_LENGTH } from "@/lib/coach/messages";
import { dbSendCoachMessage, dbMarkThreadRead } from "@/lib/mutations/coach-messages";
import type {
  CoachMessagesResponse,
  CoachMessageSendResponse,
} from "@/schemas/api/responses";

const sendSchema = z.object({
  body: z.string().trim().min(1, "Message is empty").max(MESSAGE_MAX_LENGTH),
});

interface ActiveCoach {
  coachId:   string;
  coachName: string | null;
}

/** Resolve the caller's active coach, or null when unconnected. */
async function getActiveCoach(userId: string): Promise<ActiveCoach | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT cc.coach_id, p.full_name AS coach_name
       FROM coach_connections cc
       LEFT JOIN profiles p ON p.id = cc.coach_id
       WHERE cc.customer_id = ? AND cc.status = 'active' LIMIT 1`,
    )
    .bind(userId)
    .first<{ coach_id: string; coach_name: string | null }>();
  if (!row) return null;
  return { coachId: row.coach_id, coachName: row.coach_name };
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const coach = await getActiveCoach(user.id);
  if (!coach) return notFound("You're not connected to a coach.");

  const messages = await listThread(coach.coachId, user.id, 100);
  return NextResponse.json({
    messages,
    counterpartyName: coach.coachName,
  } satisfies CoachMessagesResponse);
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const coach = await getActiveCoach(user.id);
  if (!coach) return notFound("You're not connected to a coach.");

  const parsed = await validateBody(req, sendSchema);
  if (!parsed.ok) return parsed.response;

  const rl = rateLimit(`client-msg:${user.id}`, 60, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000), "Slow down — try again in a minute.");

  const env = await getEnvAsync();
  const me = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();

  const res = await dbSendCoachMessage({
    coachId:    coach.coachId,
    clientId:   user.id,
    senderRole: "client",
    body:       parsed.data.body,
    senderName: me?.full_name ?? null,
  });
  if (!res.ok) return badRequest(res.error);

  const thread = await listThread(coach.coachId, user.id, 100);
  const message = thread.find((m) => m.id === res.id);
  if (!message) return serverError("Message saved but could not be read back.");
  return NextResponse.json({ message } satisfies CoachMessageSendResponse, { status: 201 });
}

export async function PATCH() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const coach = await getActiveCoach(user.id);
  if (!coach) return NextResponse.json({ ok: true }); // No-op when unconnected.

  await dbMarkThreadRead(coach.coachId, user.id, "client");
  return NextResponse.json({ ok: true });
}

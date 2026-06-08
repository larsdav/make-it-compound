/**
 * Coach-side message thread REST mirror.
 *
 *   GET    /api/coach/clients/[clientId]/messages  → thread (oldest→newest)
 *   POST   /api/coach/clients/[clientId]/messages  → coach sends a message
 *   PATCH  /api/coach/clients/[clientId]/messages  → mark the client's
 *                                                    messages read
 *
 * Mirrors the web Server Actions in
 * `app/(coach)/coach/clients/[id]/messages.actions.ts`; both call the same
 * `lib/mutations/coach-messages` + `lib/coach/messages` helpers.
 *
 * Auth gate: caller must have an active coach_connections row for this
 * client (assertCoachAccess). Admin bypass can READ but NOT send — the
 * read-only coach boundary, matching the web action.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { unauthorized, notFound, forbidden, rateLimited, badRequest, serverError } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { listThread, MESSAGE_MAX_LENGTH } from "@/lib/coach/messages";
import { dbSendCoachMessage, dbMarkThreadRead } from "@/lib/mutations/coach-messages";
import type {
  CoachMessagesResponse,
  CoachMessageSendResponse,
} from "@/schemas/api/responses";

const sendSchema = z.object({
  body: z.string().trim().min(1, "Message is empty").max(MESSAGE_MAX_LENGTH),
});

async function resolveCounterpartyName(clientId: string): Promise<string | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(clientId)
    .first<{ full_name: string | null }>();
  return row?.full_name ?? null;
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok) return notFound();

  const [messages, counterpartyName] = await Promise.all([
    listThread(user.id, clientId, 100),
    resolveCounterpartyName(clientId),
  ]);

  void logCoachAccess({
    coachId: user.id, customerId: clientId, action: "message.view", isAdmin: access.isAdminBypass,
  }).catch(() => undefined);

  return NextResponse.json({ messages, counterpartyName } satisfies CoachMessagesResponse);
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok) return notFound();
  // Read-only coach boundary: admins viewing a client can't message as them.
  if (access.isAdminBypass) return forbidden("Admin view is read-only for messaging.");

  const parsed = await validateBody(req, sendSchema);
  if (!parsed.ok) return parsed.response;

  const rl = rateLimit(`coach-msg:${user.id}:${clientId}`, 60, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000), "Sending too fast — slow down.");

  const env = await getEnvAsync();
  const me = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();

  const res = await dbSendCoachMessage({
    coachId:    user.id,
    clientId,
    senderRole: "coach",
    body:       parsed.data.body,
    senderName: me?.full_name ?? null,
  });
  if (!res.ok) return badRequest(res.error);

  void logCoachAccess({
    coachId: user.id, customerId: clientId, action: "message.send", metadata: { message_id: res.id },
  }).catch(() => undefined);

  // Return the persisted row so the client can replace its optimistic copy.
  const thread = await listThread(user.id, clientId, 100);
  const message = thread.find((m) => m.id === res.id);
  if (!message) return serverError("Message saved but could not be read back.");
  return NextResponse.json({ message } satisfies CoachMessageSendResponse, { status: 201 });
}

export async function PATCH(
  _req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok) return notFound();

  await dbMarkThreadRead(user.id, clientId, "coach");
  return NextResponse.json({ ok: true });
}

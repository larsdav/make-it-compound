/**
 * Shared coach <-> client messaging mutations.
 *
 * The single write path behind BOTH the web Server Actions
 * (`app/(coach)/.../messages.actions.ts`, `app/(app)/app/coach-messages.actions.ts`)
 * and the REST mirrors (`/api/coach/clients/[clientId]/messages`,
 * `/api/coach/messages`). Per the web↔mobile parity contract, both clients
 * call through here so the side effects (notify + live invalidation) can
 * never diverge.
 *
 * Responsibilities layered on top of the raw `lib/coach/messages` data layer:
 *   • notify() the RECIPIENT (in-app row + WebSocket fanout + native push),
 *   • pushInvalidate(recipientId, ["coach_messages"]) so an open thread
 *     refetches live via <RealtimeMount tables={["coach_messages"]}>.
 *
 * Authorization is the CALLER's job — the action/route asserts the active
 * coach_connections row (assertCoachAccess for coach senders, the customer's
 * own active connection for client senders) before calling in. This helper
 * takes already-verified ids.
 */

import { sendByCoach, sendByClient, markThreadRead } from "@/lib/coach/messages";
import { notify } from "@/lib/notifications";
import { pushInvalidate } from "@/lib/realtime";
import { logger } from "@/lib/log";

const log = logger.child({ module: "mutations.coach-messages" });

export interface SendCoachMessageInput {
  coachId:    string;
  clientId:   string;
  /** Who is sending — drives the data-layer scope + the recipient. */
  senderRole: "coach" | "client";
  body:       string;
  /** Display name of the sender, for the recipient's notification title. */
  senderName?: string | null;
}

export type SendCoachMessageResult =
  | { ok: true; id: string }
  | { ok: false; error: string };

/**
 * Persist a message + fan out the recipient's notification and live
 * invalidation. The DB insert is authoritative; notify/invalidate are
 * best-effort (notify() swallows its own errors; pushInvalidate is
 * fire-and-forget) so a fanout hiccup never fails the send.
 */
export async function dbSendCoachMessage(
  input: SendCoachMessageInput,
): Promise<SendCoachMessageResult> {
  const sendFn = input.senderRole === "coach" ? sendByCoach : sendByClient;
  const res = await sendFn({
    coachId:  input.coachId,
    clientId: input.clientId,
    body:     input.body,
  });
  if (!res.ok) return res;

  // The recipient is the OTHER party. Coach reads at /coach/clients/[id];
  // client reads at /app/coach-thread.
  const recipientId =
    input.senderRole === "coach" ? input.clientId : input.coachId;
  const actionUrl =
    input.senderRole === "coach"
      ? "/app/coach-thread"
      : `/coach/clients/${input.clientId}`;
  const who = input.senderName?.trim()
    ? input.senderName.trim()
    : input.senderRole === "coach" ? "Your coach" : "Your client";

  // In-app row + WebSocket fanout + native push. notify() is internally
  // try/caught and waitUntil-wrapped, so we don't await its fanout.
  await notify({
    userId:    recipientId,
    type:      "coach_message",
    title:     `New message from ${who}`,
    body:      input.body.length > 140 ? `${input.body.slice(0, 139)}…` : input.body,
    actionUrl,
  }).catch((err) => log.error("notify_failed", { recipientId, err }));

  // Live refetch for an open thread. Fire-and-forget by contract.
  void pushInvalidate(recipientId, ["coach_messages"]).catch((err) =>
    log.error("invalidate_failed", { recipientId, err }),
  );

  return { ok: true, id: res.id };
}

/**
 * Mark the OTHER side's messages read for the viewer. Thin pass-through to
 * the data layer, kept here so both the web action and REST mirror share one
 * import surface for message mutations.
 */
export async function dbMarkThreadRead(
  coachId: string,
  clientId: string,
  viewer: "coach" | "client",
): Promise<void> {
  await markThreadRead(coachId, clientId, viewer);
}

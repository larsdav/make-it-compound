/**
 * Booking-ingest mutation — the single write path behind the
 * `/api/coach/booking-ingest` route (Tier B of the bring-your-own-scheduler
 * feature).
 *
 * When a client completes a booking through the embedded scheduler
 * (Calendly / Cal.com), the client's browser forwards the widget's
 * booking-success `postMessage` here. We:
 *   • set the coach's next-session pointer (preserving their cadence), and
 *   • notify the coach a session was booked.
 *
 * CRITICAL anti-spoof invariant: the caller resolves `(coachId, clientId)` from
 * the authenticated session's ACTIVE `coach_connections` row and passes them in
 * here. The postMessage body is NEVER trusted for identity — the worst a forged
 * message can do is move the SPOofer's OWN next-session pointer.
 *
 * Best-effort by design: if `startTime` is absent or out of bounds we skip the
 * pointer write but still don't error — a missed pointer just means the coach
 * sets it manually (today's behavior, no regression).
 */

import { setNextSessionOnly } from "@/lib/coach/cadence";
import { notify } from "@/lib/notifications";
import { logger } from "@/lib/log";

const log = logger.child({ module: "mutations.coach-booking-ingest" });

/** Reject a start time in the past or more than this far out (sanity bound). */
const MAX_FUTURE_MS = 366 * 24 * 60 * 60 * 1000; // ~12 months

export type BookingSource = "calendly_embed" | "calcom_embed";

export interface IngestBookingInput {
  /** Server-resolved from the active connection — NEVER from the client body. */
  coachId:   string;
  /** Server-resolved (= the authenticated caller). */
  clientId:  string;
  /** The client's display name, for the coach's notification copy. */
  clientName?: string | null;
  source:    BookingSource;
  /** ISO-8601 UTC start of the booked session, if the widget provided it. */
  startTime?: string;
}

export type IngestBookingResult =
  | { ok: true; pointerSet: boolean }
  | { ok: false; error: string };

/**
 * Returns `pointerSet: false` (still ok) when the start time is missing or
 * fails the sanity bound — the coach notification still fires so they know a
 * booking happened.
 */
export async function ingestBooking(input: IngestBookingInput): Promise<IngestBookingResult> {
  const startTime = validStartTime(input.startTime);
  let pointerSet = false;

  if (startTime) {
    const res = await setNextSessionOnly({
      coachId:       input.coachId,
      clientId:      input.clientId,
      nextSessionAt: startTime,
      bookingSource: input.source,
    });
    if (res.ok) {
      pointerSet = true;
    } else {
      log.warn("pointer_write_failed", { coachId: input.coachId, error: res.error });
    }
  }

  const who = input.clientName?.trim() || "A client";
  const when = startTime ? ` for ${formatWhen(startTime)}` : "";

  // In-app row + WebSocket fanout + native push. Idempotent via dedupeId so a
  // double-fired widget event (or a re-book of the same slot) notifies once.
  await notify({
    userId:    input.coachId,
    type:      "system",
    title:     "Session booked",
    body:      `${who} booked a session${when}.`,
    actionUrl: `/coach/clients/${input.clientId}`,
    dedupeId:  `booking:${input.coachId}:${input.clientId}:${startTime ?? "unknown"}`,
  }).catch((err) => log.error("notify_failed", { coachId: input.coachId, err }));

  return { ok: true, pointerSet };
}

/** ISO-8601 string if parseable, not in the past, and within the future bound. */
function validStartTime(raw: string | undefined): string | null {
  if (!raw) return null;
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return null;
  const now = Date.now();
  if (t < now) return null;
  if (t > now + MAX_FUTURE_MS) return null;
  return new Date(t).toISOString();
}

/** Compact human time for the notification body (UTC — coach-tz refinement TBD). */
function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-US", {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC",
    }) + " UTC";
  } catch {
    return iso;
  }
}

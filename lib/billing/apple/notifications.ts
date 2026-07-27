/**
 * App Store Server Notifications V2 — inbound HINT decoding.
 *
 * A notification body is `{ "signedPayload": "<JWS>" }`. Per the trust model
 * (server-api.ts) we deliberately do NOT verify the JWS signature — the
 * payload is decoded only to extract the notification identity (UUID, type)
 * and a transaction id, and the authoritative state is then fetched from the
 * App Store Server API. Nothing decoded here is ever written to the DB.
 */

import { decodeJwsPayload } from "./server-api";

export interface AppleNotificationHint {
  notificationUUID:      string;
  notificationType:      string;
  subtype:               string | null;
  /** Null for TEST notifications (they carry no transaction). */
  originalTransactionId: string | null;
  /** Which Apple environment EMITTED the notification (untrusted hint). */
  environment:           string | null;
}

interface NotificationPayload {
  notificationType?: string;
  subtype?:          string;
  notificationUUID?: string;
  data?: {
    environment?:           string;
    signedTransactionInfo?: string;
    signedRenewalInfo?:     string;
  };
}

/** Decode a raw V2 notification body into a hint, or null when malformed. */
export function decodeAppleNotification(rawBody: string): AppleNotificationHint | null {
  let signedPayload: string;
  try {
    const parsed = JSON.parse(rawBody) as { signedPayload?: unknown };
    if (typeof parsed?.signedPayload !== "string") return null;
    signedPayload = parsed.signedPayload;
  } catch {
    return null;
  }

  const payload = decodeJwsPayload<NotificationPayload>(signedPayload);
  if (!payload?.notificationUUID || !payload.notificationType) return null;

  // Transaction id: prefer the transaction JWS, fall back to renewal info
  // (both carry originalTransactionId).
  let originalTransactionId: string | null = null;
  const txn = payload.data?.signedTransactionInfo
    ? decodeJwsPayload<{ originalTransactionId?: string }>(payload.data.signedTransactionInfo)
    : null;
  const renewal = payload.data?.signedRenewalInfo
    ? decodeJwsPayload<{ originalTransactionId?: string }>(payload.data.signedRenewalInfo)
    : null;
  originalTransactionId = txn?.originalTransactionId ?? renewal?.originalTransactionId ?? null;

  return {
    notificationUUID:      payload.notificationUUID,
    notificationType:      payload.notificationType,
    subtype:               payload.subtype ?? null,
    originalTransactionId,
    environment:           payload.data?.environment ?? null,
  };
}

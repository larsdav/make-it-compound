/**
 * Quiet-hours gate for Web Push.
 *
 * A fixed-UTC notification pipeline can land an OS push at 3am local. We don't
 * have (and don't need) a per-user scheduler — the in-app bell + email already
 * deliver on the existing cron/fanout path. We just hold the *noisy* channel
 * (the OS push) during the recipient's local night, then let the next event or
 * app open surface it. Urgent types bypass the gate entirely.
 *
 * Pure + dependency-free (uses Intl, available on the Workers runtime). Fails
 * OPEN: an unknown/invalid timezone returns "not quiet" so a bad tz never
 * silently swallows a wanted push.
 */

import type { NotificationType } from "@/lib/types/db";

/** Default quiet window: 22:00 (inclusive) → 07:00 (exclusive) local. */
export const QUIET_START_HOUR = 22;
export const QUIET_END_HOUR = 7;

/**
 * Notification types that ALWAYS push, even at 3am — security signals and
 * account-operability events the user would want immediately. Everything else
 * (bills, anomalies framed as nudges, monthly report, coach activity, system
 * milestones) respects quiet hours.
 */
export const URGENT_PUSH_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "unusual_activity",
  "plaid_reauth_required",
  "subscription_payment_failed",
  "account_deletion_scheduled",
  "account_deletion_cancelled",
]);

export function isUrgentPushType(type: string): boolean {
  return URGENT_PUSH_TYPES.has(type as NotificationType);
}

/** The recipient's local hour (0–23) for `date`, or null if tz is unusable. */
export function localHour(timezone: string | null | undefined, date: Date): number | null {
  if (!timezone) return null;
  try {
    const s = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      hour12: false,
    }).format(date);
    const h = parseInt(s, 10);
    // hour12:false can emit "24" at midnight in some ICU builds — normalize.
    return Number.isFinite(h) ? h % 24 : null;
  } catch {
    return null;
  }
}

/**
 * Is it currently quiet hours for this timezone? Unknown tz → false (send).
 * Window wraps midnight (start > end), so `h >= start || h < end`.
 */
export function isQuietHours(
  timezone: string | null | undefined,
  date: Date,
  startHour: number = QUIET_START_HOUR,
  endHour: number = QUIET_END_HOUR,
): boolean {
  const h = localHour(timezone, date);
  if (h === null) return false;
  return startHour > endHour
    ? h >= startHour || h < endHour    // wraps midnight (the usual case)
    : h >= startHour && h < endHour;   // same-day window
}

/**
 * Should we deliver this push right now? Urgent types always yes; otherwise
 * suppress during the recipient's local quiet hours.
 */
export function shouldPushNow(
  type: string,
  timezone: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (isUrgentPushType(type)) return true;
  return !isQuietHours(timezone, now);
}

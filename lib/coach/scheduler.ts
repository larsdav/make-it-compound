/**
 * Booking-scheduler detection for a coach's stored `booking_url`.
 *
 * A coach saves a personal scheduling link (Calendly, Cal.com, or anything
 * else) on their profile. We can render a KNOWN provider as an in-app embed;
 * anything else falls back to the outbound link. This module is the single
 * source of truth for "which provider is this URL, and what does its embed +
 * booking-success postMessage contract look like" — shared by the embed
 * component (rendering) and the booking-ingest listener (which success event
 * to trust and from which origin).
 *
 * Pure + dependency-free so it unit-tests cleanly and can run on either the
 * server (link surfaces) or the client (embed + listener).
 */

export type SchedulerProvider = "calendly" | "calcom" | "other";

/**
 * The per-provider contract the client listener needs: the exact
 * `postMessage` origin to accept and the success event name to match. `null`
 * for `other` — we never attach a listener to an unknown origin.
 */
export interface SchedulerEmbedContract {
  provider: SchedulerProvider;
  /** Allowed `MessageEvent.origin` for the booking-success postMessage. */
  messageOrigin: string | null;
  /** The provider's booking-success event identifier. */
  successEvent: string | null;
}

/**
 * Classify a booking URL by host. Returns `"other"` for an empty/invalid URL
 * or any host we don't embed — the caller degrades to the outbound link.
 *
 * Host matching is suffix-based so subdomains resolve correctly:
 *   calendly.com, www.calendly.com            → "calendly"
 *   cal.com, app.cal.com, <user>.cal.com      → "calcom"
 * A look-alike like `calendly.com.evil.example` is rejected (it does not END
 * with `.calendly.com` and isn't exactly `calendly.com`).
 */
export function detectScheduler(bookingUrl: string | null | undefined): SchedulerProvider {
  const host = parseHost(bookingUrl);
  if (!host) return "other";
  if (host === "calendly.com" || host.endsWith(".calendly.com")) return "calendly";
  if (host === "cal.com" || host.endsWith(".cal.com")) return "calcom";
  return "other";
}

/** Host (lowercased) of an https URL, or null if unparseable / non-https. */
function parseHost(bookingUrl: string | null | undefined): string | null {
  if (!bookingUrl) return null;
  let u: URL;
  try {
    u = new URL(bookingUrl);
  } catch {
    return null;
  }
  // Only ever embed https origins — never frame http/other schemes.
  if (u.protocol !== "https:") return null;
  return u.hostname.toLowerCase();
}

/**
 * The embed/listener contract for a booking URL. `other` carries null origin +
 * event so the listener is never attached to an unrecognized scheduler.
 */
export function schedulerContract(bookingUrl: string | null | undefined): SchedulerEmbedContract {
  const provider = detectScheduler(bookingUrl);
  switch (provider) {
    case "calendly":
      return {
        provider,
        messageOrigin: "https://calendly.com",
        // Calendly widget event on a completed booking.
        successEvent: "calendly.event_scheduled",
      };
    case "calcom":
      return {
        provider,
        messageOrigin: "https://app.cal.com",
        // Cal.com embed event on a completed booking.
        successEvent: "bookingSuccessful",
      };
    default:
      return { provider: "other", messageOrigin: null, successEvent: null };
  }
}

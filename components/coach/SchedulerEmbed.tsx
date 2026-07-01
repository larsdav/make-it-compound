"use client";

/**
 * In-app booking scheduler for a coach's stored `booking_url`.
 *
 * Renders a KNOWN provider (Calendly / Cal.com) as an inline embed so a client
 * books WITHOUT leaving Compound; an unrecognized URL degrades to the existing
 * outbound link (never a blank iframe — framing an arbitrary origin is both
 * CSP-blocked and a clickjacking/SSRF-adjacent risk). Provider detection is
 * centralized in `lib/coach/scheduler.ts`.
 *
 * Two render modes:
 *   • `mode="modal"` (default) — a "Book a call" button that opens the embed in
 *     a Dialog. Used on the directory + public-profile cards to preserve layout.
 *   • `mode="inline"` — the embed rendered directly. Used on the connected-coach
 *     surface.
 *
 * Tier B (booking ingest): when `ingest` is true AND the viewer is a connected
 * client, a booking-success `postMessage` from the widget is forwarded to
 * `/api/coach/booking-ingest`, which sets the coach's next-session pointer and
 * notifies them. The listener is ORIGIN-GUARDED and never trusts the message
 * body for identity — the server resolves (coach, client) from the session's
 * active connection. See `lib/coach/scheduler.ts` for the per-provider contract.
 *
 * CSP: Calendly needs no change (already allowlisted in lib/csp.ts). Cal.com
 * requires the app.cal.com / cal.com allowlist added alongside this component.
 * The Calendly widget.js is loaded via next/script to stay on the nonce path
 * under strict-dynamic, and only ONCE across every mounted instance.
 */

import { useEffect, useRef, useState } from "react";
import Script from "next/script";
import Dialog from "@/components/ui/Dialog";
import { schedulerContract, type SchedulerProvider } from "@/lib/coach/scheduler";

const CALENDLY_WIDGET_JS = "https://assets.calendly.com/assets/external/widget.js";
const CALCOM_EMBED_JS = "https://app.cal.com/embed/embed.js";

interface SchedulerEmbedProps {
  bookingUrl: string;
  /** How to present the embed. Defaults to a button that opens a modal. */
  mode?: "modal" | "inline";
  /** Button label for modal mode. */
  ctaLabel?: string;
  /** Tier B — forward booking-success events to the ingest endpoint. Only pass
   *  true where the viewer is a connected client (e.g. the coach-thread page). */
  ingest?: boolean;
  className?: string;
}

export default function SchedulerEmbed({
  bookingUrl,
  mode = "modal",
  ctaLabel = "Book a Free Intro Call →",
  ingest = false,
  className,
}: SchedulerEmbedProps) {
  const { provider, messageOrigin, successEvent } = schedulerContract(bookingUrl);
  const [open, setOpen] = useState(false);

  // Unknown scheduler → outbound link fallback (today's behavior). Also covers
  // an empty/invalid URL, which detectScheduler classifies as "other".
  if (provider === "other") {
    if (!bookingUrl) return null;
    return (
      <a
        href={bookingUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={
          className ??
          "inline-block w-full text-center px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:brightness-90 transition"
        }
      >
        {ctaLabel}
      </a>
    );
  }

  const embed = (
    <SchedulerWidget
      provider={provider}
      bookingUrl={bookingUrl}
      ingest={ingest}
      messageOrigin={messageOrigin}
      successEvent={successEvent}
    />
  );

  if (mode === "inline") {
    return <div className={className}>{embed}</div>;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          className ??
          "inline-block w-full text-center px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:brightness-90 transition"
        }
      >
        {ctaLabel}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Book a session" size="xl">
        {open && embed}
      </Dialog>
    </>
  );
}

/**
 * The actual widget container + provider script + (optional) booking-success
 * listener. Split out so the listener effect only mounts when the embed is
 * actually shown (inline, or a modal that's open).
 */
function SchedulerWidget({
  provider,
  bookingUrl,
  ingest,
  messageOrigin,
  successEvent,
}: {
  provider: SchedulerProvider;
  bookingUrl: string;
  ingest: boolean;
  messageOrigin: string | null;
  successEvent: string | null;
}) {
  const posted = useRef(false);

  useEffect(() => {
    if (!ingest || !messageOrigin || !successEvent) return;
    // Narrow into locals so the closure below sees non-null types.
    const origin = messageOrigin;
    const event = successEvent;

    function onMessage(e: MessageEvent) {
      // Origin guard: only accept the widget's own origin.
      if (e.origin !== origin) return;
      const data = e.data as unknown;
      if (!isBookingSuccess(data, provider, event)) return;
      // Guard against the provider firing the event more than once per mount.
      if (posted.current) return;
      posted.current = true;

      const startTime = extractStartTime(data, provider);
      // The server derives (coach, client) from the session — the body carries
      // only advisory metadata, never identity.
      void fetch("/api/coach/booking-ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, startTime }),
      }).catch(() => {
        // Best-effort: a failed ingest just leaves next_session_at unset
        // (coach sets it manually) — never surface an error over a booking.
        posted.current = false;
      });
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [ingest, messageOrigin, successEvent, provider]);

  if (provider === "calendly") {
    return (
      <>
        <div
          className="calendly-inline-widget"
          data-url={bookingUrl}
          style={{ minWidth: "320px", height: "630px" }}
        />
        <Script src={CALENDLY_WIDGET_JS} strategy="afterInteractive" />
      </>
    );
  }

  // Cal.com — the embed script reads the link off the anchor's data attribute.
  return (
    <>
      <div style={{ minWidth: "320px", height: "630px", overflow: "auto" }}>
        <a data-cal-link={calcomLinkFromUrl(bookingUrl)} data-cal-config='{"layout":"month_view"}'>
          Book a session
        </a>
      </div>
      <Script src={CALCOM_EMBED_JS} strategy="afterInteractive" />
    </>
  );
}

/** Cal.com's embed wants the path portion (`user/event`), not the full URL. */
function calcomLinkFromUrl(bookingUrl: string): string {
  try {
    return new URL(bookingUrl).pathname.replace(/^\/+/, "");
  } catch {
    return bookingUrl;
  }
}

/** Narrow an untrusted postMessage payload to the provider's success event. */
function isBookingSuccess(
  data: unknown,
  provider: SchedulerProvider,
  successEvent: string,
): boolean {
  if (typeof data !== "object" || data === null) return false;
  const rec = data as Record<string, unknown>;
  if (provider === "calendly") {
    return rec.event === successEvent;
  }
  // Cal.com posts { type: "bookingSuccessful", ... } (namespaced envelope).
  return rec.type === successEvent;
}

/**
 * Best-effort start-time extraction from the widget payload. Both providers
 * carry it in nested, provider-specific shapes; when we can't find it we send
 * undefined and the ingest route simply skips setting the pointer (no error).
 */
function extractStartTime(data: unknown, provider: SchedulerProvider): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const rec = data as Record<string, unknown>;
  if (provider === "calcom") {
    const payload = rec.data as Record<string, unknown> | undefined;
    const startTime = payload?.startTime;
    return typeof startTime === "string" ? startTime : undefined;
  }
  // Calendly's event payload nests URIs, not the raw time; the ingest route
  // tolerates a missing startTime. (A future enhancement can resolve the
  // event URI server-side.)
  return undefined;
}

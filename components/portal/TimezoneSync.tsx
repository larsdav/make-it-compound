"use client";

import { useEffect } from "react";
import { saveTimezone } from "@/app/(app)/actions";
import { logClientError } from "@/lib/log-client";

interface Props {
  storedTimezone: string | null;
}

/**
 * Invisible component — detects the browser's IANA timezone on mount and
 * persists it to the profile if it differs from the stored value. No UI.
 */
export default function TimezoneSync({ storedTimezone }: Props) {
  useEffect(() => {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (detected && detected !== storedTimezone) {
      // Invisible + idempotent: it retries on the next portal load, so a failure
      // is logged and never surfaced. Left unhandled it was a floating rejection.
      void saveTimezone(detected).catch((err) => {
        logClientError("portal.timezone_sync_failed", err, { module: "portal.timezone-sync" });
      });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

"use client";

import { useEffect } from "react";
import { saveTimezone } from "@/app/(app)/actions";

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
      void saveTimezone(detected);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

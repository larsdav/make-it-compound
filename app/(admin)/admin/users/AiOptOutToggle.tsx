"use client";

import { useState, useTransition } from "react";
import { adminSetAiOptOut } from "./actions";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

/**
 * Per-user AI opt-out toggle on the admin users table (Privacy Policy §9).
 * Optimistic flip with rollback + inline error on failure.
 */
export function AiOptOutToggle({ userId, initialOptedOut }: { userId: string; initialOptedOut: boolean }) {
  const [optedOut, setOptedOut] = useState(initialOptedOut);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const toggle = () => {
    const next = !optedOut;
    setOptedOut(next);
    setError(null);
    startTransition(async () => {
      try {
        const result = await adminSetAiOptOut(userId, next);
        if (!result.ok) {
          setOptedOut(!next);
          setError(result.error);
        }
      } catch (err) {
        // Roll the switch back: an AI opt-out that only flipped in the UI would
        // read as honoured while the user's data still reaches the model.
        logClientError("admin.ai_opt_out_failed", err, { module: "admin.users" });
        setOptedOut(!next);
        setError(toastActionError(err, "Couldn't save that. Check your connection and try again — the setting is unchanged."));
      }
    });
  };

  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        aria-pressed={optedOut}
        className={`text-xs px-2 py-0.5 rounded-full transition-colors disabled:opacity-50 ${
          optedOut
            ? "bg-amber-100 text-amber-800 dark:bg-gold-deep/20 dark:text-gold-light"
            : "bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50"
        }`}
        title={optedOut ? "AI processing is OFF for this user — click to re-enable" : "AI processing is on — click to opt the user out"}
      >
        {optedOut ? "AI off" : "AI on"}
      </button>
      {error && <p className="text-[10px] text-red-600 mt-1">{error}</p>}
    </div>
  );
}

"use client";

/**
 * Live session mode — coach controls (client detail page).
 *
 * During a call, the coach pushes a screen to the client's open Compound
 * tabs ("everyone look at the budget"). The client gets a follow prompt the
 * first time and auto-follows for the rest of the session once accepted
 * (SessionFollowListener). View-state only — never data.
 */

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { pushSessionNavAction } from "@/app/(coach)/coach/clients/[id]/session-nav.actions";
import { SESSION_NAV_TARGETS } from "@/lib/coach/session-nav";
import Card from "@/components/ui/Card";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  customerId: string;
  readOnly:   boolean;
}

export default function SessionNavBar({ customerId, readOnly }: Props) {
  const [open, setOpen] = useState(false);
  const [lastPushed, setLastPushed] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (readOnly) return null;

  function push(path: string, label: string) {
    startTransition(async () => {
      try {
        const res = await pushSessionNavAction({ customerId, path });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        setLastPushed(path);
        toast.success(`Sent — if they're in Compound, ${label} opens on their screen.`);
      } catch (err) {
        // lastPushed is only stamped on success — the bar must never claim it
        // moved the client's screen when the push never left.
        logClientError("coach.session_nav_push_failed", err, { module: "coach.session-nav" });
        toastActionError(err, "Couldn't send them there. Check your connection and try again.");
      }
    });
  }

  return (
    <Card bordered shadow={false} className="p-5">
      <header className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50">Live Session</h3>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="text-xs font-semibold text-brand-green hover:underline"
        >
          {open ? "Hide" : "Open controls"}
        </button>
      </header>

      {open && (
        <>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed mt-2 mb-3">
            On a call? Send the client&apos;s open Compound tab to a screen so
            you&apos;re both looking at the same thing. They&apos;ll get a
            &ldquo;follow along&rdquo; prompt the first time.
          </p>
          <div className="flex flex-wrap gap-2">
            {SESSION_NAV_TARGETS.map((t) => (
              <button
                key={t.path}
                type="button"
                onClick={() => push(t.path, t.label)}
                disabled={pending}
                className={`px-3 py-2 min-h-[36px] rounded-lg text-xs font-semibold border transition-colors disabled:opacity-50 ${
                  lastPushed === t.path
                    ? "bg-brand-green text-white border-brand-green"
                    : "border-stone-300 dark:border-white/10 text-gray-700 dark:text-ink-50/80 hover:border-brand-green hover:text-brand-green"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

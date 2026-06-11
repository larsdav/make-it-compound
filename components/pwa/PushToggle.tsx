"use client";

/**
 * Push notifications enable/disable control for the notification-settings page.
 *
 * Self-contained: reads support + current permission/subscription on mount,
 * then drives subscribe/unsubscribe via lib/push/client.ts. Surfaces the three
 * states users actually hit — unsupported, blocked (must un-block at the OS/
 * browser level), and on/off — instead of failing silently.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  isPushSupported,
  pushPermission,
  isSubscribed,
  subscribeToPush,
  unsubscribeFromPush,
} from "@/lib/push/client";

type State = "loading" | "unsupported" | "blocked" | "on" | "off";

export default function PushToggle() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      if (!isPushSupported()) return setState("unsupported");
      if (pushPermission() === "denied") return setState("blocked");
      setState((await isSubscribed()) ? "on" : "off");
    })();
  }, []);

  async function enable() {
    setBusy(true);
    let r: Awaited<ReturnType<typeof subscribeToPush>>;
    try {
      r = await subscribeToPush();
    } catch {
      // subscribeToPush threw (network during registration / SW error) —
      // clear busy so the toggle isn't stuck on "…".
      setBusy(false);
      toast.error("Couldn't enable push notifications");
      return;
    }
    setBusy(false);
    if (r.ok) {
      setState("on");
      toast.success("Push notifications on for this device");
    } else if (r.reason === "denied") {
      setState("blocked");
      toast.error("Notifications are blocked in your browser settings");
    } else if (r.reason === "not_configured") {
      toast.error("Push isn't available right now");
    } else {
      toast.error("Couldn't enable push notifications");
    }
  }

  async function disable() {
    setBusy(true);
    try {
      await unsubscribeFromPush();
    } catch {
      setBusy(false);
      toast.error("Couldn't turn off push notifications. Please try again.");
      return;
    }
    setBusy(false);
    setState("off");
    toast.success("Push notifications off for this device");
  }

  if (state === "loading") {
    return <div className="h-10 w-40 animate-pulse rounded-lg bg-stone-200 dark:bg-ink-750" />;
  }

  if (state === "unsupported") {
    return (
      <p className="text-sm text-stone-500 dark:text-ink-50/65">
        This browser doesn&apos;t support push notifications. Try installing Compound to your home
        screen, or use a different browser.
      </p>
    );
  }

  if (state === "blocked") {
    return (
      <p className="text-sm text-amber-700 dark:text-amber-400">
        Notifications are blocked. Re-enable them for this site in your browser settings, then
        refresh.
      </p>
    );
  }

  const on = state === "on";
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm font-medium text-brand-black dark:text-ink-50">
          Push notifications on this device
        </p>
        <p className="text-sm text-stone-500 dark:text-ink-50/65">
          Bill reminders, unusual-activity alerts, and milestones — even when the app is closed.
        </p>
      </div>
      <button
        type="button"
        onClick={on ? disable : enable}
        disabled={busy}
        aria-busy={busy}
        className={`min-h-[44px] shrink-0 rounded-xl px-4 py-2 text-sm font-semibold transition disabled:opacity-60 ${
          on
            ? "border border-stone-300 text-brand-black hover:bg-stone-100 dark:border-white/5 dark:text-ink-50 dark:hover:bg-ink-750"
            : "bg-brand-green dark:bg-pine-deep text-white hover:bg-brand-green/90"
        }`}
      >
        {busy ? "…" : on ? "Turn off" : "Turn on"}
      </button>
    </div>
  );
}

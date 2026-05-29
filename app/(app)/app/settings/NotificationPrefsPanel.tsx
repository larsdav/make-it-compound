"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { updateNotificationPrefs, type NotificationPrefs } from "./notification-prefs-actions";

/**
 * Notification preferences card on the settings page.
 *
 * Covers the two non-transactional email channels (newsletter,
 * product_updates) and the in-app categories the bell surfaces. The
 * non-transactional toggles flip `profiles.notification_prefs.<channel>`;
 * the in-app categories are stored under the same JSON column so a single
 * column captures every channel choice.
 *
 * Transactional emails (magic link, billing, security alerts) are NOT
 * gated by these flags — those are required by CAN-SPAM and the spec
 * says they always send. The UI calls that out explicitly.
 */

interface Props {
  initial: NotificationPrefs;
}

const TOGGLES: Array<{ key: keyof NotificationPrefs; label: string; description: string; transactional?: boolean }> = [
  { key: "newsletter",       label: "Newsletter",                description: "Monthly recap of new features, tips, and stories from coaches." },
  { key: "product_updates",  label: "Product updates",           description: "Heads-up when we ship something significant — usually < 1 email a month." },
  { key: "inapp_plaid",      label: "Bank-connection alerts",     description: "Reauth prompts and sync failures in the bell. Recommended to keep on." },
  { key: "inapp_activity",   label: "Unusual-activity alerts",    description: "In-app surface when the anomaly detector flags something on your account." },
];

export default function NotificationPrefsPanel({ initial }: Props) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(initial);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function toggle(key: keyof NotificationPrefs) {
    const next: NotificationPrefs = { ...prefs, [key]: !prefs[key] };
    setPrefs(next); // optimistic
    startTransition(async () => {
      const result = await updateNotificationPrefs(next);
      if (result.error) {
        // Roll back on failure so the UI tracks server truth.
        setPrefs(prefs);
        toast.error(result.error);
      } else {
        toast.success("Saved");
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-3">
      <div className="space-y-3">
        {TOGGLES.map((t) => (
          <label
            key={t.key}
            htmlFor={`notif-${t.key}`}
            className="flex items-start gap-3 cursor-pointer"
          >
            <input
              id={`notif-${t.key}`}
              type="checkbox"
              checked={prefs[t.key] ?? defaultFor(t.key)}
              onChange={() => toggle(t.key)}
              disabled={isPending}
              className="mt-0.5 h-4 w-4 accent-brand-green cursor-pointer disabled:opacity-50"
            />
            <span className="block flex-1">
              <span className="block text-sm font-semibold text-brand-black dark:text-white">{t.label}</span>
              <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.description}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs text-slate-500 dark:text-slate-400 pt-3 border-t border-stone-100 dark:border-gray-800">
        Magic-link sign-in emails, billing receipts, and security alerts always send, regardless of these settings — those are required to operate your account.
      </p>
    </div>
  );
}

// Defaults: opt-OUT model. Subscribed unless the user has explicitly opted
// out. Mirrors the server-side fallback in notification-prefs-actions.ts.
function defaultFor(_key: keyof NotificationPrefs): boolean {
  return true;
}

"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

/**
 * Notification preferences — the single control surface for every channel.
 *
 * Reads + writes the canonical `notification_preferences` row via
 * /api/notifications/preferences (the same row the email unsubscribe links
 * write to). Grouped into: email cadence, alerts (email + in-app), and
 * marketing. Toggles save instantly and optimistically.
 *
 * Transactional / security emails (magic link, billing receipts, unusual-
 * activity security alerts) are NOT represented here — they always send and
 * the footer calls that out explicitly.
 */

export interface NotificationPrefs {
  nudgesEnabled:             boolean;
  nudgeFrequency:            "weekly" | "biweekly" | "off";
  preferredDay:              string;
  emailWinsEnabled:          boolean;
  emailMonthlyReportEnabled: boolean;
  inappPlaidEnabled:         boolean;
  inappAnomalyEnabled:       boolean;
  emailAnomalyEnabled:       boolean;
  emailReauthEnabled:        boolean;
  emailBillRemindersEnabled: boolean;
  inappMonthlyReportEnabled: boolean;
  newsletterEnabled:         boolean;
  productUpdatesEnabled:     boolean;
  inappBudgetAlertsEnabled:  boolean;
  budgetAlertThresholdPct:   number;
  weeklyDigestEnabled:       boolean;
}

interface Props {
  initial: NotificationPrefs;
}

type BoolKey = {
  [K in keyof NotificationPrefs]: NotificationPrefs[K] extends boolean ? K : never;
}[keyof NotificationPrefs];

interface ToggleDef {
  key:         BoolKey;
  label:       string;
  description: string;
}

interface Section {
  title:   string;
  blurb?:  string;
  toggles: ToggleDef[];
}

const SECTIONS: Section[] = [
  {
    title: "Coaching & Summaries",
    toggles: [
      { key: "weeklyDigestEnabled",       label: "Weekly Digest (In-App + Push)", description: "Sunday recap of your week with money — spend vs last week, top category, budget health, and your win." },
      { key: "emailWinsEnabled",          label: "Weekly Win (Email)",       description: "A Friday celebration email when you hit a real milestone. No win, no email." },
      { key: "emailMonthlyReportEnabled", label: "Monthly Report (Email)",   description: "Your month in numbers, delivered on the 1st." },
      { key: "inappMonthlyReportEnabled", label: "Monthly Report (In-App)",  description: "A bell notification on the 1st when your previous month's report is ready." },
    ],
  },
  {
    title: "Alerts",
    blurb: "How you hear about things that need a look. In-app shows in the bell; email lands in your inbox.",
    toggles: [
      { key: "inappBudgetAlertsEnabled",  label: "Budget Alerts (In-App + Push)", description: "A bell + push the moment a category crosses your chosen share of its budget. Threshold is set below." },
      { key: "emailAnomalyEnabled",       label: "Spending Alerts (Email)",      description: "Heads-up email when a category runs well above your 3-month average." },
      { key: "inappAnomalyEnabled",       label: "Spending Alerts (In-App)",     description: "The same spending heads-up in the notification bell." },
      { key: "emailReauthEnabled",        label: "Bank Reconnect (Email)",       description: "Email when a bank connection expires and needs reconnecting." },
      { key: "inappPlaidEnabled",         label: "Bank-Connection Alerts (In-App)", description: "Reconnect prompts and sync failures in the bell. Recommended to keep on." },
      { key: "emailBillRemindersEnabled", label: "Bill Reminders",               description: "A nudge a few days before a recurring bill typically charges." },
    ],
  },
  {
    title: "Marketing",
    toggles: [
      { key: "newsletterEnabled",     label: "Newsletter",      description: "Monthly recap of new features, tips, and stories from coaches." },
      { key: "productUpdatesEnabled", label: "Product Updates", description: "Heads-up when we ship something significant — usually < 1 email a month." },
    ],
  },
];

const NUDGE_OPTIONS: Array<{ value: NotificationPrefs["nudgeFrequency"]; label: string }> = [
  { value: "weekly",   label: "Weekly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "off",      label: "Off" },
];

// Warning-tier threshold for the budget alert. 100 = "only when I go over".
const THRESHOLD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 75,  label: "At 75% spent" },
  { value: 80,  label: "At 80% spent" },
  { value: 90,  label: "At 90% spent" },
  { value: 100, label: "Only when over" },
];

export default function NotificationPrefsPanel({ initial }: Props) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(initial);
  const [isPending, startTransition] = useTransition();

  async function persist(next: NotificationPrefs, patch: Partial<NotificationPrefs>) {
    const previous = prefs;
    setPrefs(next); // optimistic
    startTransition(async () => {
      try {
        const res = await fetch("/api/notifications/preferences", {
          method:  "PATCH",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify(patch),
        });
        if (!res.ok) throw new Error(`save failed (${res.status})`);
        const server = (await res.json()) as NotificationPrefs;
        setPrefs(server); // reconcile to server truth
        toast.success("Saved");
      } catch {
        setPrefs(previous); // rollback
        toast.error("Could not save — try again");
      }
    });
  }

  function toggle(key: BoolKey) {
    const next = { ...prefs, [key]: !prefs[key] };
    void persist(next, { [key]: next[key] } as Partial<NotificationPrefs>);
  }

  function setNudgeFrequency(value: NotificationPrefs["nudgeFrequency"]) {
    const next = { ...prefs, nudgeFrequency: value };
    void persist(next, { nudgeFrequency: value });
  }

  function setBudgetThreshold(value: number) {
    const next = { ...prefs, budgetAlertThresholdPct: value };
    void persist(next, { budgetAlertThresholdPct: value });
  }

  return (
    <div className="space-y-7">
      {/* Mid-month nudge — frequency select rather than a single toggle. */}
      <div>
        <h3 className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-ink-50/50 mb-3">
          Mid-Month Check-In
        </h3>
        <div className="flex items-start gap-3">
          <span className="block flex-1">
            <span className="block text-sm font-semibold text-brand-black dark:text-ink-50">Budget Nudge</span>
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              A warm, coach-toned check-in partway through the month.
            </span>
          </span>
          <select
            value={prefs.nudgeFrequency}
            onChange={(e) => setNudgeFrequency(e.target.value as NotificationPrefs["nudgeFrequency"])}
            disabled={isPending}
            aria-label="Budget nudge frequency"
            className="rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm px-2 py-1.5 text-brand-black dark:text-ink-50 disabled:opacity-50 focus:ring-2 focus:ring-brand-green focus:outline-none"
          >
            {NUDGE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
      </div>

      {SECTIONS.map((section) => (
        <div key={section.title}>
          <h3 className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-ink-50/50 mb-1">
            {section.title}
          </h3>
          {section.blurb && (
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">{section.blurb}</p>
          )}
          <div className="space-y-3 mt-2">
            {section.toggles.map((t) => (
              <label
                key={t.key}
                htmlFor={`notif-${t.key}`}
                className="flex items-start gap-3 cursor-pointer"
              >
                <input
                  id={`notif-${t.key}`}
                  type="checkbox"
                  checked={prefs[t.key]}
                  onChange={() => toggle(t.key)}
                  disabled={isPending}
                  className="mt-0.5 h-4 w-4 accent-brand-green cursor-pointer disabled:opacity-50"
                />
                <span className="block flex-1">
                  <span className="block text-sm font-semibold text-brand-black dark:text-ink-50">{t.label}</span>
                  <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{t.description}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      ))}

      {/* Budget-alert threshold — only meaningful while the master budget-alert
          toggle (in the Alerts section) is on. A select rather than a toggle
          because the warning point is a continuum, with "Only when over" as the
          quietest setting. */}
      <div>
        <h3 className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-ink-50/50 mb-3">
          Budget Alert Threshold
        </h3>
        <div className="flex items-start gap-3">
          <span className="block flex-1">
            <span className="block text-sm font-semibold text-brand-black dark:text-ink-50">Warn Me When a Category Reaches</span>
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              {prefs.inappBudgetAlertsEnabled
                ? "We'll alert you once per category each month at this point, and again if it goes over."
                : "Turn on “Budget alerts” above to use this."}
            </span>
          </span>
          <select
            value={prefs.budgetAlertThresholdPct}
            onChange={(e) => setBudgetThreshold(Number(e.target.value))}
            disabled={isPending || !prefs.inappBudgetAlertsEnabled}
            aria-label="Budget alert threshold"
            className="rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm px-2 py-1.5 text-brand-black dark:text-ink-50 disabled:opacity-50 focus:ring-2 focus:ring-brand-green focus:outline-none"
          >
            {THRESHOLD_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
      </div>

      <p className="text-xs text-gray-500 dark:text-ink-50/65 pt-4 border-t border-stone-100 dark:border-white/8">
        Magic-link sign-in emails, billing receipts, and security alerts always send, regardless of these settings — those are required to operate your account.
      </p>
    </div>
  );
}

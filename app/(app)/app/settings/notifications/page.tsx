import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getNotificationPrefs } from "@/lib/notification-prefs";
import NotificationPrefsPanel from "../NotificationPrefsPanel";
import type { NotificationPrefs } from "../NotificationPrefsPanel";
import PushToggle from "@/components/pwa/PushToggle";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Notifications",
  robots: { index: false, follow: false },
};

export default async function NotificationsSettingsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  // Canonical source: notification_preferences (migration 0054 folded every
  // channel in). getNotificationPrefs returns all-enabled defaults when the
  // user has no row yet — matching the opt-out model.
  const p = await getNotificationPrefs(env.DB_CORE, user.id);
  const initial: NotificationPrefs = {
    nudgesEnabled:             p.nudgesEnabled,
    nudgeFrequency:            p.nudgeFrequency,
    preferredDay:              p.preferredDay,
    emailWinsEnabled:          p.emailWinsEnabled,
    emailMonthlyReportEnabled: p.emailMonthlyReportEnabled,
    inappPlaidEnabled:         p.inappPlaidEnabled,
    inappAnomalyEnabled:       p.inappAnomalyEnabled,
    emailAnomalyEnabled:       p.emailAnomalyEnabled,
    emailReauthEnabled:        p.emailReauthEnabled,
    emailBillRemindersEnabled: p.emailBillRemindersEnabled,
    inappMonthlyReportEnabled: p.inappMonthlyReportEnabled,
    newsletterEnabled:         p.newsletterEnabled,
    productUpdatesEnabled:     p.productUpdatesEnabled,
    inappBudgetAlertsEnabled:  p.inappBudgetAlertsEnabled,
    budgetAlertThresholdPct:   p.budgetAlertThresholdPct,
    weeklyDigestEnabled:       p.weeklyDigestEnabled,
    dailySummaryEnabled:       p.dailySummaryEnabled,
    milestonesEnabled:         p.milestonesEnabled,
  };

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <Link
        href="/app/settings"
        className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
      >
        <span aria-hidden="true">←</span>
        All settings
      </Link>
      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Notifications</h2>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-5">
          Choose what lands in your inbox and in the bell. Toggles save instantly.
        </p>
        <NotificationPrefsPanel initial={initial} />
      </Card>

      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Device Notifications</h2>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-5">
          Turn on push to get alerts even when Compound is closed. This setting is per-device —
          enable it on each phone or computer you use.
        </p>
        <PushToggle />
      </Card>
    </div>
  );
}

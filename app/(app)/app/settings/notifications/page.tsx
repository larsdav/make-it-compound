import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import NotificationPrefsPanel from "../NotificationPrefsPanel";
import type { NotificationPrefs } from "../notification-prefs-actions";

export const metadata: Metadata = {
  title: "Notifications",
  robots: { index: false, follow: false },
};

function resolvePrefs(raw: unknown): NotificationPrefs {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    newsletter:      obj.newsletter      !== false,
    product_updates: obj.product_updates !== false,
    inapp_plaid:     obj.inapp_plaid     !== false,
    inapp_activity:  obj.inapp_activity  !== false,
  };
}

export default async function NotificationsSettingsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  const row = await env.DB_CORE
    .prepare("SELECT notification_prefs FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ notification_prefs: string }>();

  const parsed = ((): unknown => {
    if (!row) return {};
    try { return JSON.parse(row.notification_prefs); } catch { return {}; }
  })();

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Notifications</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
          Choose what lands in your inbox and in the bell. Toggles save instantly.
        </p>
        <NotificationPrefsPanel initial={resolvePrefs(parsed)} />
      </div>
    </div>
  );
}

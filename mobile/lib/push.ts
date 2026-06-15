/**
 * Native push plumbing — registration + deep-link routing.
 *
 * The server sends through FCM HTTP v1 (lib/notifications/push.ts on the
 * web app; iOS is proxied via FCM→APNs), so the token we register is the
 * NATIVE device token (`getDevicePushTokenAsync`), not an Expo push token.
 * It lands in the `device_tokens` table via POST /api/devices/register.
 *
 * Deep links: the server's notify() puts the WEB path in `data.url`
 * (e.g. "/app/budget?cover=<id>"). `routeForPushData` maps those web paths
 * onto the mobile router so a tap opens the matching native screen.
 */

import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import * as Sentry from "@sentry/react-native";
import { api } from "./api";

// Foreground presentation. The server sends an FCM `notification` block, so
// Android auto-displays pushes while the app is backgrounded/killed — but a
// FOREGROUND push is handed to the app, and without a handler expo-notifications
// drops it silently (the "works in-app but never pops up as a system
// notification while the app is open" symptom). This makes it surface as a
// real heads-up notification regardless of app state. Registered at module
// load (lib/push is imported by the root layout) so it's set before any push
// arrives.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    priority: Notifications.AndroidNotificationPriority.HIGH,
  }),
});

/** Ask permission (no-op if already granted) and upsert the native token.
 *  Returns true when a token was registered. Never throws. */
export async function registerForPushNotifications(): Promise<boolean> {
  // Remote push is not supported in Expo Go (removed in SDK 53). Skip
  // registration silently — a dev build is required to test push.
  if (Constants.appOwnership === "expo") return false;

  try {
    const settings = await Notifications.getPermissionsAsync();
    let status = settings.status;
    if (status !== "granted") {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== "granted") return false;

    if (Platform.OS === "android") {
      // Per-category channels so users get granular OS-level control. Ids
      // must match the server's androidChannelForType map in
      // lib/notifications/push.ts (web repo) — keep in lockstep. "default"
      // remains for pushes sent by servers deployed before the channel map.
      //
      // Importance HIGH is what makes a notification appear as a heads-up
      // "pop up" banner; IMPORTANCE.DEFAULT only files it silently in the
      // shade. NOTE: Android locks a channel's importance once created — these
      // values apply to fresh installs only. A device that already created a
      // channel at DEFAULT keeps it until the app is reinstalled / its data is
      // cleared (or the user raises it in system settings).
      await Promise.all([
        Notifications.setNotificationChannelAsync("default", {
          name: "Default",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
        }),
        Notifications.setNotificationChannelAsync("budget-alerts", {
          name: "Budget alerts",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
        }),
        Notifications.setNotificationChannelAsync("coach-activity", {
          name: "Coach activity",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
        }),
        Notifications.setNotificationChannelAsync("account", {
          name: "Account & security",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
        }),
      ]);
    }

    const token = (await Notifications.getDevicePushTokenAsync()).data as string;
    if (!token) return false;
    await api.devices.register(token, Platform.OS === "ios" ? "ios" : "android");
    return true;
  } catch (err) {
    // Permission prompts and token fetches can fail on simulators / fresh
    // installs — log, never block app startup.
    Sentry.captureException(err);
    return false;
  }
}

/** The server-stamped notification type for a push payload (notify() puts
 *  it in `data.type`), or "unknown" — feeds the push analytics events. */
export function pushNotificationType(
  data: Record<string, unknown> | null | undefined,
): string {
  return data && typeof data.type === "string" && data.type ? data.type : "unknown";
}

/** Mobile route for a notification payload, or null to stay put.
 *  Accepts the server's web `actionUrl` (data.url) and falls back to the
 *  notification `type`. */
export function routeForPushData(data: Record<string, unknown> | null | undefined): string | null {
  if (!data) return null;

  const url = typeof data.url === "string" ? data.url : null;
  if (url) {
    const path = url.replace(/^compound:\/\//, "/").split("?")[0] ?? "";
    if (path.startsWith("/app/budget")) return "/(app)/budget";
    if (path.startsWith("/app/transactions")) return "/(app)/transactions";
    if (path.startsWith("/app/accounts")) return "/(app)/accounts";
    if (path.startsWith("/app/settings/billing")) return "/(app)/settings/subscription";
    if (path.startsWith("/app/coach") || path.startsWith("/app/messages")) return "/(app)/coach";
    if (path.startsWith("/app/bills")) return "/(app)/bills";
    if (path.startsWith("/app/subscriptions")) return "/(app)/subscriptions";
    if (path.startsWith("/app/reports")) return "/(app)/reports";
    if (path.startsWith("/app/goals")) return "/(app)/goals";
    if (path.startsWith("/app/debts")) return "/(app)/debts";
    if (path.startsWith("/app/notifications")) return "/(app)/notifications";
    if (path.startsWith("/app")) return "/(app)";
  }

  const type = typeof data.type === "string" ? data.type : null;
  switch (type) {
    case "budget_threshold_warning":
    case "budget_threshold_over":
    case "budget_alert":
      return "/(app)/budget";
    case "plaid_reauth_required":
    case "plaid_sync_failed":
    case "plaid_connected":
    case "bank_reconnect":
      return "/(app)/accounts";
    case "subscription_payment_failed":
    case "subscription_trial_ending":
    case "payment_failed":
      return "/(app)/settings/subscription";
    case "coach_message":
    case "coach_connected":
    case "coach_disconnected":
    case "session_note":
    case "coach_invitation":
      return "/(app)/coach";
    case "spending_anomaly":
      return "/(app)/transactions";
    case "recurring_detected":
      return "/(app)/subscriptions";
    case "monthly_report":
      return "/(app)/reports";
    default:
      return null;
  }
}

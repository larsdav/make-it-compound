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
import * as Sentry from "@sentry/react-native";
import { api } from "./api";

/** Ask permission (no-op if already granted) and upsert the native token.
 *  Returns true when a token was registered. Never throws. */
export async function registerForPushNotifications(): Promise<boolean> {
  try {
    const settings = await Notifications.getPermissionsAsync();
    let status = settings.status;
    if (status !== "granted") {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== "granted") return false;

    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "Default",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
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
    case "bank_reconnect":
      return "/(app)/accounts";
    case "subscription_payment_failed":
    case "payment_failed":
      return "/(app)/settings/subscription";
    case "coach_message":
    case "coach_connected":
    case "session_note":
    case "coach_invitation":
      return "/(app)/coach";
    default:
      return null;
  }
}

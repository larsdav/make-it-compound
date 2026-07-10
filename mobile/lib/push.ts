/**
 * Native push plumbing — registration + deep-link routing.
 *
 * The server sends through FCM HTTP v1 (lib/notifications/push.ts on the
 * web app; iOS is proxied via FCM→APNs), so the token we register is an FCM
 * registration token, NOT an Expo push token. On Android
 * `getDevicePushTokenAsync()` already returns the FCM token. On iOS that call
 * returns a raw APNs token, which FCM v1 rejects (INVALID_ARGUMENT) — so iOS
 * mints its FCM token via @react-native-firebase/messaging instead (requires
 * GoogleService-Info.plist + the APNs key uploaded to Firebase). Either way it
 * lands in the `device_tokens` table via POST /api/devices/register.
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

// Marks a notification we re-presented ourselves (see presentForegroundPush)
// so it doesn't loop back through the foreground handler / received listener.
const FOREGROUND_PRESENTED_FLAG = "__micForegroundPresented";

/** True for a remote (FCM/APNs) push, as opposed to a local notification. The
 *  trigger union includes input shapes without a `type`, so narrow defensively. */
function isRemotePushTrigger(trigger: Notifications.NotificationTrigger | null): boolean {
  return !!trigger && typeof trigger === "object" && "type" in trigger && trigger.type === "push";
}

// Foreground presentation. The server sends an FCM `notification` block so the
// OS auto-displays pushes while the app is backgrounded/killed. A FOREGROUND
// push is instead handed to the app:
//   - iOS honours this handler and shows the banner — so we present here.
//   - Android does NOT: for a message carrying a `notification` block,
//     setNotificationHandler is bypassed and nothing is posted to the tray
//     (expo/expo#11068, #10133 — the "works backgrounded, never shows while
//     the app is open, Android only" symptom). We re-present those manually in
//     presentForegroundPush() (called from the root layout's received
//     listener), so here we SUPPRESS expo's own attempt for a foreground
//     Android remote push to avoid an empty/duplicate tray entry.
// Registered at module load (lib/push is imported by the root layout) so it's
// set before any push arrives.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    if (isRemotePushTrigger(notification.request.trigger) && Platform.OS === "android") {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: true,
      };
    }
    return {
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      priority: Notifications.AndroidNotificationPriority.HIGH,
    };
  },
});

/**
 * Android notification channel per server-stamped notification type. MUST stay
 * in lockstep with `androidChannelForType` in the web repo's
 * lib/notifications/push.ts (the channel the server stamps on the FCM message)
 * AND with the channels created in registerForPushNotifications below.
 */
export function androidChannelForType(type: string | undefined): string {
  switch (type) {
    case "budget_threshold_warning":
    case "budget_threshold_over":
    case "spending_anomaly":
    case "recurring_detected":
    case "monthly_report":
      return "budget-alerts";
    case "coach_message":
    case "coach_invoice":
    case "coach_connected":
    case "coach_disconnected":
      return "coach-activity";
    case "goal_completed":
    case "goal_halfway":
    case "debt_paid_off":
    case "net_worth_milestone":
      return "milestones";
    default:
      // Plaid health, billing, security, lifecycle, system.
      return "account";
  }
}

/**
 * Re-present a foreground remote push on Android. No-op on iOS (the handler
 * already shows it) and for anything that isn't a remote push (local
 * notifications, incl. the copy we present here — flagged to break the loop).
 *
 * Android silently drops foreground notification-block pushes
 * (expo/expo#11068); the received listener still fires, so we rebuild the
 * notification as an immediate local one on the same per-type channel as the
 * server stamped, restoring the heads-up banner. Never throws.
 */
export async function presentForegroundPush(
  notification: Notifications.Notification,
): Promise<void> {
  if (Platform.OS !== "android") return;
  if (!isRemotePushTrigger(notification.request.trigger)) return;

  const content = notification.request.content;
  const data = (content.data ?? {}) as Record<string, unknown>;
  if (data[FOREGROUND_PRESENTED_FLAG]) return;
  // A notification-block push always carries a title; bail if somehow absent
  // (a data-only message has nothing to show and is handled elsewhere).
  if (!content.title && !content.body) return;

  const type = typeof data.type === "string" ? data.type : undefined;
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: content.title ?? undefined,
        body: content.body ?? undefined,
        data: { ...data, [FOREGROUND_PRESENTED_FLAG]: "1" },
      },
      // ChannelAwareTriggerInput: present immediately on a specific channel.
      trigger: { channelId: androidChannelForType(type) },
    });
  } catch (err) {
    Sentry.captureException(err);
  }
}

/**
 * Shared tail of registration once permission is already known to be
 * granted: creates the Android channels, mints/refreshes the native token,
 * and upserts it server-side. Returns true when a token was registered.
 * Never throws (caught internally — callers can rely on a plain boolean).
 */
async function completeRegistration(): Promise<boolean> {
  try {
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
        Notifications.setNotificationChannelAsync("milestones", {
          name: "Milestones & celebrations",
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

    // Token type differs by platform: Android's device push token IS the FCM
    // registration token, but iOS's is a raw APNs token that FCM v1 rejects.
    // So on iOS we mint the FCM token via RN Firebase (dynamically imported so
    // the native module never loads in Expo Go / the vitest suite). The
    // Expo-Go guard in the callers means this only runs in a real dev/prod
    // build.
    let token: string | null;
    if (Platform.OS === "ios") {
      const { default: messaging } = await import("@react-native-firebase/messaging");
      // Ensure the APNs token is wired to Firebase before requesting the FCM
      // token (idempotent; required when app-delegate proxying is off).
      await messaging().registerDeviceForRemoteMessages();
      token = await messaging().getToken();
    } else {
      token = (await Notifications.getDevicePushTokenAsync()).data as string;
    }
    if (!token) return false;
    await api.devices.register(token, Platform.OS === "ios" ? "ios" : "android");
    return true;
  } catch (err) {
    // Token fetches can fail on simulators / fresh installs — log, never
    // block app startup.
    Sentry.captureException(err);
    return false;
  }
}

/** Ask permission (no-op if already granted) and upsert the native token.
 *  May show the OS permission dialog — pair with the priming flow
 *  (lib/push-priming.ts) rather than calling this cold. Returns true when a
 *  token was registered. Never throws. */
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
    return await completeRegistration();
  } catch (err) {
    // Permission prompts can fail on simulators / fresh installs — log,
    // never block app startup.
    Sentry.captureException(err);
    return false;
  }
}

/**
 * Silent token (re)registration for an ALREADY-granted permission — never
 * shows the OS prompt. Safe to call unconditionally on every authenticated
 * app boot (unlike {@link registerForPushNotifications}) so a token refresh
 * (reinstall, OS-level token rotation) keeps reaching the server without
 * risking a cold, context-free permission prompt. Returns false (a no-op)
 * when permission isn't already granted — pair with the priming flow
 * (lib/push-priming.ts) or `registerForPushNotifications` to actually ask.
 * Never throws.
 */
export async function registerForPushNotificationsIfGranted(): Promise<boolean> {
  if (Constants.appOwnership === "expo") return false;

  try {
    const settings = await Notifications.getPermissionsAsync();
    if (settings.status !== "granted") return false;
    return await completeRegistration();
  } catch (err) {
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
    // The late-December Wrapped push (type "system", metadata.subtype
    // "wrapped") carries actionUrl /app/wrapped.
    if (path.startsWith("/app/wrapped")) return "/(app)/wrapped";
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
    // A coach-issued bill (actionUrl /app/settings/billing) — the read-only
    // invoice list lives on the subscription screen (store-safe, pay links out).
    case "coach_invoice":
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
    case "goal_completed":
    case "goal_halfway":
      return "/(app)/goals";
    case "debt_paid_off":
      return "/(app)/debts";
    case "net_worth_milestone":
      return "/(app)/net-worth";
    default:
      return null;
  }
}

/** Perform navigation for a notification tap. Returns the resolved target (for
 *  analytics) or null to stay put.
 *
 *  Uses `navigate`, NOT `push`: the daily safe-to-spend notification targets the
 *  dashboard root ("/app" → "/(app)"). `router.push` to a BARE GROUP layout
 *  mounts a second copy of the `(app)` Tabs navigator with no child screen
 *  selected, which renders a blank screen (2026-06-26 fix — the rest of the app
 *  reaches the dashboard via `router.replace("/(app)")`, never push). `navigate`
 *  resolves to the existing home tab instead, and for the concrete leaf routes
 *  it behaves like push (or pops back if already in history). */
export function performPushTap(
  data: Record<string, unknown> | null | undefined,
  navigate: (href: string) => void,
): string | null {
  const target = routeForPushData(data);
  if (target) navigate(target);
  return target;
}

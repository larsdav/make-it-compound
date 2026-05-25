/**
 * Push notification registration.
 *
 * Called once per signed-in launch from the (app) layout. The token is
 * idempotent — POSTing the same one again just bumps `last_seen_at`
 * server-side, so we don't dedupe locally.
 *
 * Permission flow:
 *   1. Check current status with getPermissionsAsync().
 *   2. If undetermined → request.
 *   3. If denied → bail silently. The user can re-enable in OS Settings;
 *      we surface a "tap to enable" link inside /settings later.
 *
 * Token retrieval:
 *   - iOS: APNs token via `getDevicePushTokenAsync()` then FCM exchanges
 *     it server-side. We POST whatever Expo hands us; FCM HTTP v1 with
 *     iOS-via-FCM proxy accepts the FCM token from `getDevicePushTokenAsync`
 *     when google-services config is bundled (handled by EAS Build).
 *   - Android: native FCM token.
 *
 * For Expo Go (dev): Expo's push token is returned instead — won't fire
 * notifications from our FCM server, but the registration round-trip
 * still works so the table can be inspected.
 */

import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { registerDevice } from "@/api/endpoints";

/**
 * Set the foreground-presentation behaviour. Called once from the (app)
 * layout BEFORE we ever try to register for push tokens; not at module
 * load (which would otherwise force every consumer — including jest test
 * environments — to install the native module).
 */
export function configureNotificationPresentation(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge:  true,
    }),
  });
}

export async function registerForPushNotifications(opts: {
  appVersion: string;
}): Promise<{ token: string; platform: "ios" | "android" } | null> {
  if (!Device.isDevice) {
    // Simulators don't have a push token (iOS simulator gets an
    // emulated one in Expo Go that we don't want to register).
    return null;
  }

  let permission = await Notifications.getPermissionsAsync();
  if (permission.status === "undetermined") {
    permission = await Notifications.requestPermissionsAsync();
  }
  if (permission.status !== "granted") {
    return null;
  }

  if (Platform.OS === "android") {
    // Default channel — surfaced by FCM messages without an explicit channel.
    await Notifications.setNotificationChannelAsync("default", {
      name:         "Default",
      importance:   Notifications.AndroidImportance.DEFAULT,
      lightColor:   "#085041",
      vibrationPattern: [0, 250, 250, 250],
    });
  }

  let token: string;
  try {
    const result = await Notifications.getDevicePushTokenAsync();
    token = result.data;
  } catch {
    return null;
  }

  const platform = (Platform.OS === "ios" ? "ios" : "android") as "ios" | "android";
  try {
    await registerDevice({ platform, token, appVersion: opts.appVersion });
  } catch {
    // Server unreachable — return the token anyway so the caller can
    // retry on next launch. The registration table is idempotent.
  }
  return { token, platform };
}

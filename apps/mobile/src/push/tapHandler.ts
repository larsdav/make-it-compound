/**
 * Push notification tap routing.
 *
 * When the server sends a push, it includes a `url` in the `data` field
 * (set by `lib/notifications/push.ts` → `dispatchPushIfTokens` →
 * `payload.url`). The URL is either:
 *
 *   compound://app/notifications              — generic, go to bell
 *   compound://app/tx/<id>                    — open transaction detail
 *   compound://app/accounts                   — open accounts (e.g. reauth)
 *   https://makeitcompound.com/app/...        — Universal Link, same effect
 *
 * `useNotificationTapHandler` wires both:
 *   - the initial-notification case (app launched from a tap on a push
 *     while it was killed)
 *   - the live response listener (taps while the app is foregrounded
 *     or backgrounded but not killed)
 *
 * Mount once in the root layout.
 */

import { useEffect } from "react";
import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import * as Linking from "expo-linking";

function urlToRoute(url: string | undefined): string | null {
  if (!url) return null;
  // Convert "compound://app/foo" or "https://makeitcompound.com/app/foo"
  // into "/app/foo" for expo-router.
  try {
    const parsed = Linking.parse(url);
    if (!parsed.path) return null;
    return "/" + parsed.path.replace(/^\/+/, "");
  } catch {
    return null;
  }
}

export function useNotificationTapHandler() {
  const router = useRouter();

  useEffect(() => {
    // App launched from a notification (cold start).
    void (async () => {
      const last = await Notifications.getLastNotificationResponseAsync();
      const url = last?.notification.request.content.data?.url as string | undefined;
      const route = urlToRoute(url);
      if (route) router.push(route as never);
    })();

    // Live tap while the app is running.
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const url = response.notification.request.content.data?.url as string | undefined;
      const route = urlToRoute(url);
      if (route) router.push(route as never);
    });
    return () => sub.remove();
  }, [router]);
}

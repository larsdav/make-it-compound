/**
 * Server wrapper around the client NotificationsBell.
 *
 * Fetches the initial notification list and unread count server-side so the
 * bell hydrates with real data — no loading flicker. The realtime channel
 * on `notifications` (publication added in migration 0032) flows changes
 * through router.refresh(), which re-runs this wrapper.
 */

import { listNotifications, countUnread } from "@/lib/notifications";
import NotificationsBell from "./NotificationsBell";
import { logger } from "@/lib/log";

const log = logger.child({ module: "components.portal.notifications-bell" });

export default async function NotificationsBellMount({ userId }: { userId: string }) {
  // Soft-fail — a transient D1 hiccup must not crash the portal layout.
  // The bell will hydrate empty; the WebSocket stream still works.
  let items: Awaited<ReturnType<typeof listNotifications>> = [];
  let unread = 0;
  try {
    [items, unread] = await Promise.all([
      listNotifications(userId),
      countUnread(userId),
    ]);
  } catch (err) {
    log.error("init_failed", { err });
  }

  return (
    <>
      <NotificationsBell initialNotifications={items} initialUnread={unread} />
    </>
  );
}

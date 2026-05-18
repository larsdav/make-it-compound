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
import RealtimeMount from "@/components/portal/RealtimeMount";

export default async function NotificationsBellMount({ userId }: { userId: string }) {
  const [items, unread] = await Promise.all([
    listNotifications(userId),
    countUnread(userId),
  ]);

  return (
    <>
      <NotificationsBell initialNotifications={items} initialUnread={unread} />
      {/* Filter at the source — Realtime only delivers this user's rows. */}
      <RealtimeMount tables={[{ table: "notifications", filter: `user_id=eq.${userId}` }]} />
    </>
  );
}

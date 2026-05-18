"use client";

import { useRealtimeRefresh, type RealtimeTable } from "@/lib/hooks/useRealtimeRefresh";

/**
 * Drop-in client component that wires Realtime refresh into a server-rendered
 * page. Renders nothing visible — just registers the subscription on mount
 * and unregisters on unmount.
 *
 * USAGE — pass simple table names for "all rows I'm allowed to see":
 *
 *   <RealtimeMount tables={["accounts", "plaid_items"]} />
 *
 * For high-volume tables prefer the filtered form so the broadcast is
 * scoped server-side, reducing bandwidth and dropped-event noise:
 *
 *   <RealtimeMount tables={[
 *     { table: "transactions", filter: `user_id=eq.${userId}` },
 *     "accounts",
 *   ]} />
 */
export default function RealtimeMount({ tables }: { tables: readonly RealtimeTable[] }) {
  useRealtimeRefresh({ tables });
  return null;
}

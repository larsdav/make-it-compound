"use client";

import { useRealtimeRefresh } from "@/lib/hooks/useRealtimeRefresh";

/**
 * Drop-in client component that wires Realtime refresh into a server-rendered
 * page. Renders nothing visible — just registers the subscription on mount
 * and unregisters on unmount.
 *
 * USAGE — at the bottom of any server-rendered page:
 *
 *   <RealtimeMount tables={["transactions", "accounts"]} />
 *
 * Different pages opt into different tables to keep subscription counts
 * minimal. A single user navigating between portal pages will only ever
 * have a handful of channels open at once.
 */
export default function RealtimeMount({ tables }: { tables: readonly string[] }) {
  useRealtimeRefresh({ tables });
  return null;
}

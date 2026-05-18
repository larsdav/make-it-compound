import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Server component that surfaces a prominent banner when the user has at
 * least one Plaid Item in `needs_reauth` state. Reads from the cached
 * plaid_items.status column — never calls Plaid directly.
 *
 * Renders nothing when all items are healthy.
 *
 * Mounted in `app/(app)/layout.tsx` so it shows on every portal page until
 * the user re-authenticates the connection.
 */
export default async function ReauthBanner({ userId }: { userId: string }) {
  // Service role: bypasses RLS and is cheaper than the user-session client
  // for a single indexed lookup. The query is filtered by user_id so the
  // service-role bypass doesn't expose anything cross-user.
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("plaid_items")
    .select("id, institution_name, requires_reauth_at")
    .eq("user_id", userId)
    .eq("status", "needs_reauth")
    .order("requires_reauth_at", { ascending: false })
    .limit(3);

  if (error || !data || data.length === 0) return null;

  const count = data.length;
  const firstInstitution = data[0]?.institution_name ?? "your bank";

  const message = count === 1
    ? `${firstInstitution} needs to be re-connected. Until you reconnect, transactions won't sync.`
    : `${count} of your banks need to be re-connected. Until you reconnect, transactions won't sync.`;

  return (
    <div
      role="alert"
      className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/40 px-4 py-3"
    >
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 text-sm text-amber-900 dark:text-amber-200">
          <svg className="w-5 h-5 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z" />
          </svg>
          <span>{message}</span>
        </div>
        <Link
          href="/app/accounts"
          className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors"
        >
          Reconnect now
        </Link>
      </div>
    </div>
  );
}

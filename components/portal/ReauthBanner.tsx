import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";

const log = logger.child({ module: "components.portal.reauth-banner" });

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
  // Soft-fail on any D1 hiccup — the banner is a hint, never load-bearing.
  let data: { id: string; institution_name: string | null; requires_reauth_at: string | null }[] = [];
  try {
    const env = await getEnvAsync();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id, institution_name, requires_reauth_at FROM plaid_items
         WHERE user_id = ? AND status = 'needs_reauth'
         ORDER BY requires_reauth_at DESC
         LIMIT 3`,
      )
      .bind(userId)
      .all<{ id: string; institution_name: string | null; requires_reauth_at: string | null }>();
    data = results ?? [];
  } catch (err) {
    log.error("lookup_failed", { err });
    return null;
  }

  if (data.length === 0) return null;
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

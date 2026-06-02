import type { Metadata } from "next";
import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeOrphan, dismissOrphan } from "./actions";

export const metadata: Metadata = {
  title: "Admin · Orphaned Plaid items",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

interface OrphanRow {
  user_id:             string;
  detected_at:         string;
  subscription_status: string | null;
  items:               number;
}

/**
 * Lists Plaid Items belonging to users with a cancelled subscription.
 * Detection is automatic (daily cost-monitor edge function); revocation
 * here is manual — pressing "Revoke" hits the same shared helper used
 * by hardDeleteUser and the Stripe subscription.deleted webhook.
 */
export default async function OrphanedItemsPage() {
  const env = await getEnvAsync();

  const { results: rows } = await env.DB_CORE
    .prepare(
      `SELECT user_id, detected_at, subscription_status
       FROM plaid_orphaned_items
       WHERE resolved_at IS NULL
       ORDER BY detected_at DESC
       LIMIT 500`,
    )
    .all<{ user_id: string; detected_at: string; subscription_status: string | null }>();

  // Group by user — multiple Items per user collapse to one row with a count.
  const grouped = new Map<string, OrphanRow>();
  for (const r of rows ?? []) {
    const existing = grouped.get(r.user_id);
    if (existing) {
      existing.items += 1;
      // Keep the earliest detection date for sorting / "stale since" display.
      if (r.detected_at < existing.detected_at) existing.detected_at = r.detected_at;
    } else {
      grouped.set(r.user_id, {
        user_id:             r.user_id,
        detected_at:         r.detected_at,
        subscription_status: r.subscription_status,
        items:               1,
      });
    }
  }
  const groupedRows = Array.from(grouped.values()).sort((a, b) =>
    a.detected_at < b.detected_at ? -1 : 1
  );

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Orphaned Plaid items</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-2xl">
          Plaid Items whose owning user has a cancelled subscription. We never auto-revoke —
          the user may resubscribe. Confirm revocation here to stop incurring the per-Item cost.
        </p>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
            <tr>
              <th className="text-left px-6 py-3">User</th>
              <th className="text-left px-6 py-3">Items</th>
              <th className="text-left px-6 py-3">Detected</th>
              <th className="text-left px-6 py-3">Sub status</th>
              <th className="text-right px-6 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {groupedRows.map((r) => (
              <tr key={r.user_id} className="border-t border-stone-100 dark:border-gray-800">
                <td className="px-6 py-4">
                  <Link href={`/admin/users/${r.user_id}`} className="font-mono text-xs text-brand-green hover:underline">
                    {r.user_id.slice(0, 8)}…
                  </Link>
                </td>
                <td className="px-6 py-4 text-brand-black dark:text-white font-semibold">{r.items}</td>
                <td className="px-6 py-4 text-slate-500 text-xs">{formatDate(r.detected_at)}</td>
                <td className="px-6 py-4 text-slate-500 text-xs">{r.subscription_status ?? "—"}</td>
                <td className="px-6 py-4 text-right">
                  <form action={revokeOrphan} className="inline">
                    <input type="hidden" name="userId" value={r.user_id} />
                    <button
                      type="submit"
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 mr-2"
                    >
                      Revoke
                    </button>
                  </form>
                  <form action={dismissOrphan} className="inline">
                    <input type="hidden" name="userId" value={r.user_id} />
                    <button
                      type="submit"
                      className="text-xs px-3 py-1.5 rounded-lg bg-stone-200 dark:bg-gray-800 text-slate-700 dark:text-slate-300 hover:bg-stone-300"
                    >
                      Dismiss
                    </button>
                  </form>
                </td>
              </tr>
            ))}
            {groupedRows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-6 py-10 text-center text-sm text-slate-500">
                  No orphaned items — every active Plaid Item belongs to an active or trialing user.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </section>
    </div>
  );
}

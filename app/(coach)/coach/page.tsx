import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { listConnectedCustomers } from "@/lib/coach/access";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import { getClientLimitState } from "@/lib/coach/limits";

export const metadata: Metadata = {
  title: "Coach · Dashboard",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function relativeDays(iso: string | null): number | null {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}

interface ClientRow {
  customerId:   string;
  fullName:     string | null;
  connectedAt:  string;
  lastActiveAt: string | null;
  plaidStatus:  "healthy" | "needs_reauth" | "no_connection";
  hasBudget:    boolean;
  budgetHealth: "on_track" | "needs_attention" | "no_data";
}

/**
 * /coach — main dashboard. Aggregates the metrics this layout needs at the
 * top, then renders a filterable client table.
 *
 * Gating: the parent layout already enforces role and active-subscription.
 * We re-check the sub here only to derive headline numbers.
 */
export default async function CoachDashboardPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  const [profile, customers, sub, limit] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT coach_connection_code FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ coach_connection_code: string | null }>(),
    listConnectedCustomers(user.id),
    getCoachSubscriptionState(user.id),
    getClientLimitState(user.id),
  ]);

  // Enrich each connected customer with health signals via three grouped queries.
  const customerIds = customers.map((c) => c.customerId);
  type PlaidItemRow = { user_id: string; status: "active" | "needs_reauth" | "disconnected" };
  type BudgetRow = { user_id: string };
  type ActivityRow = { id: string; last_active_at: string | null };

  let plaidItems: PlaidItemRow[] = [];
  let budgets: BudgetRow[] = [];
  let profilesActivity: ActivityRow[] = [];

  if (customerIds.length > 0) {
    const placeholders = customerIds.map(() => "?").join(",");
    const [p, b, pa] = await Promise.all([
      env.DB_CORE
        .prepare(`SELECT user_id, status FROM plaid_items WHERE user_id IN (${placeholders})`)
        .bind(...customerIds)
        .all<PlaidItemRow>(),
      env.DB_CORE
        .prepare(`SELECT DISTINCT user_id FROM budgets WHERE user_id IN (${placeholders})`)
        .bind(...customerIds)
        .all<BudgetRow>(),
      env.DB_CORE
        .prepare(`SELECT id, last_active_at FROM profiles WHERE id IN (${placeholders})`)
        .bind(...customerIds)
        .all<ActivityRow>(),
    ]);
    plaidItems = p.results ?? [];
    budgets = b.results ?? [];
    profilesActivity = pa.results ?? [];
  }

  const plaidByUser = new Map<string, "active" | "needs_reauth" | "disconnected" | null>();
  for (const u of customerIds) plaidByUser.set(u, null);
  for (const r of plaidItems) plaidByUser.set(r.user_id, r.status);

  const budgetByUser = new Set<string>(budgets.map((b) => b.user_id));
  const activityByUser = new Map<string, string | null>(
    profilesActivity.map((p) => [p.id, p.last_active_at]),
  );

  const enrichedRows: ClientRow[] = customers.map((c) => {
    const plaid       = plaidByUser.get(c.customerId);
    const plaidStatus = plaid === "active"       ? "healthy"
                       : plaid === "needs_reauth" ? "needs_reauth"
                       :                            "no_connection";
    const hasBudget   = budgetByUser.has(c.customerId);
    const lastActiveAt = activityByUser.get(c.customerId) ?? null;

    let budgetHealth: ClientRow["budgetHealth"] = "no_data";
    if (hasBudget && plaidStatus === "healthy") budgetHealth = "on_track";
    if (!hasBudget || plaidStatus === "needs_reauth") budgetHealth = "needs_attention";

    return {
      customerId:   c.customerId,
      fullName:     c.fullName,
      connectedAt:  c.connectedAt,
      lastActiveAt,
      plaidStatus,
      hasBudget,
      budgetHealth,
    };
  });

  // Headline metrics
  const totalClients      = enrichedRows.length;
  const activeThisWeek    = enrichedRows.filter((r) => {
    const d = relativeDays(r.lastActiveAt);
    return d !== null && d <= 7;
  }).length;
  const needAttention     = enrichedRows.filter((r) => r.budgetHealth === "needs_attention").length;
  const inactive30Plus    = enrichedRows.filter((r) => {
    const d = relativeDays(r.lastActiveAt);
    return d !== null && d > 30;
  }).length;

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Your clients</h1>
        {profile?.coach_connection_code && (
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
            Your code:{" "}
            <code className="px-2 py-1 bg-stone-100 dark:bg-gray-800 rounded font-mono text-brand-green">
              {profile.coach_connection_code}
            </code>
            {" — "}
            <Link href="/coach/invite" className="text-brand-green underline">Invite a client</Link>
          </p>
        )}
      </header>

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        <Stat label="Total clients" value={`${totalClients}${sub.clientLimit ? ` / ${sub.clientLimit}` : ""}`} sub={sub.plan ? `${sub.plan} plan` : "no plan"} />
        <Stat label="Active this week"   value={String(activeThisWeek)} />
        <Stat label="Need attention"      value={String(needAttention)}    tone={needAttention > 0 ? "warn" : undefined} />
        <Stat label="Inactive 30+ days"   value={String(inactive30Plus)}   tone={inactive30Plus > 0 ? "warn" : undefined} />
      </div>

      {limit.pct >= 0.8 && limit.limit > 0 && (
        <div className="mb-6 bg-amber-50 border border-amber-200 rounded-2xl p-4 text-sm text-amber-900">
          You&apos;ve used {limit.active} of {limit.limit} client slots ({Math.round(limit.pct * 100)}%).{" "}
          <Link href="/coach/settings/billing" className="underline font-semibold">Upgrade plan</Link>
        </div>
      )}

      {enrichedRows.length === 0 ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-10 text-center">
          <p className="text-slate-500 dark:text-slate-400">
            No clients connected yet.{" "}
            <Link href="/coach/invite" className="text-brand-green underline">Invite your first client</Link>{" "}
            or share your code{" "}
            {profile?.coach_connection_code && <strong className="text-brand-green">{profile.coach_connection_code}</strong>}.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="text-left px-6 py-3">Client</th>
                <th className="text-left px-6 py-3">Connected</th>
                <th className="text-left px-6 py-3">Last active</th>
                <th className="text-left px-6 py-3">Budget health</th>
                <th className="text-left px-6 py-3">Sync</th>
                <th className="text-right px-6 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {enrichedRows.map((c) => (
                <tr key={c.customerId} className="border-t border-stone-100 dark:border-gray-800">
                  <td className="px-6 py-4 text-sm text-brand-black dark:text-white">{c.fullName ?? "(no name set)"}</td>
                  <td className="px-6 py-4 text-sm text-slate-500">{formatDate(c.connectedAt)}</td>
                  <td className="px-6 py-4 text-sm text-slate-500">{c.lastActiveAt ? formatDate(c.lastActiveAt) : "never"}</td>
                  <td className="px-6 py-4 text-sm">
                    <BudgetBadge health={c.budgetHealth} />
                  </td>
                  <td className="px-6 py-4 text-sm">
                    <PlaidBadge status={c.plaidStatus} />
                  </td>
                  <td className="px-6 py-4 text-right">
                    <Link href={`/coach/clients/${c.customerId}`} className="text-sm font-semibold text-brand-green hover:underline">
                      View →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Realtime: refresh when a client accepts an invite or disconnects, or
          when an invitation status changes. RLS scopes events to this coach. */}
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  const v = tone === "warn" ? "text-amber-600" : "text-brand-black dark:text-white";
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${v}`}>{value}</p>
      {sub && <p className="text-xs text-slate-400 mt-1">{sub}</p>}
    </div>
  );
}

function BudgetBadge({ health }: { health: ClientRow["budgetHealth"] }) {
  const styles = {
    on_track:        "bg-emerald-100 text-emerald-700",
    needs_attention: "bg-amber-100 text-amber-700",
    no_data:         "bg-stone-100 text-slate-500",
  } as const;
  const label = {
    on_track:        "on track",
    needs_attention: "needs attention",
    no_data:         "no data",
  } as const;
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${styles[health]}`}>
      {label[health]}
    </span>
  );
}

function PlaidBadge({ status }: { status: ClientRow["plaidStatus"] }) {
  const styles = {
    healthy:        "bg-emerald-100 text-emerald-700",
    needs_reauth:   "bg-rose-100 text-rose-700",
    no_connection:  "bg-stone-100 text-slate-500",
  } as const;
  const label = {
    healthy:        "synced",
    needs_reauth:   "needs reauth",
    no_connection:  "no bank",
  } as const;
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${styles[status]}`}>
      {label[status]}
    </span>
  );
}

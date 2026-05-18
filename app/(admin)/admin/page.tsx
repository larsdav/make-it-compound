import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = {
  title: "Admin · Platform",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Platform overview — the landing page for /admin/*.
 *
 * Aggregates total users, subscription state counts, an MRR estimate, and the
 * 10 most-recent signups. Click-through links lead to the full lists at
 * /admin/users, /admin/subscriptions, /admin/clients, /admin/coaches.
 *
 * The pricing constants ($12/mo, $108/yr) match the /pricing page and the
 * Stripe-product config the user creates separately. If you change pricing,
 * update both this file and app/(main)/pricing/page.tsx.
 */
const PRICE_MONTHLY = 12;
const PRICE_ANNUAL  = 108;

/** Default Plaid cost per active Item when PLAID_COST_PER_ITEM env var is unset. */
const DEFAULT_PLAID_COST_PER_ITEM_USD = 0.50;

function plaidCostPerItem(): number {
  const raw = process.env.PLAID_COST_PER_ITEM;
  if (!raw) return DEFAULT_PLAID_COST_PER_ITEM_USD;
  const v = parseFloat(raw);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_PLAID_COST_PER_ITEM_USD;
}

export default async function AdminOverviewPage() {
  const admin = createAdminClient();

  const [
    { count: totalUsers },
    { count: trialingCount },
    { count: activeCount },
    { count: pastDueCount },
    { count: cancelledCount },
    { count: activeItemsCount },
    { count: needsReauthItemsCount },
    { data: subs },
    { data: recentProfiles },
    { data: authUsers },
  ] = await Promise.all([
    admin.from("profiles").select("id", { count: "exact", head: true }),
    admin.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "trialing"),
    admin.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "active"),
    admin.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "past_due"),
    admin.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "cancelled"),
    admin.from("plaid_items").select("id", { count: "exact", head: true }).eq("status", "active"),
    admin.from("plaid_items").select("id", { count: "exact", head: true }).eq("status", "needs_reauth"),
    admin.from("subscriptions").select("plan").eq("status", "active"),
    admin.from("profiles")
      .select("id, full_name, role, created_at, onboarding_completed_at")
      .order("created_at", { ascending: false })
      .limit(10),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);

  // Plaid cost metrics — total spend = active items × per-item cost.
  // Cost-per-paying-user lets us see whether Plaid is eating into margin
  // (we'd worry when this approaches ~10% of the customer's monthly price).
  const costPerItem    = plaidCostPerItem();
  const plaidMonthly   = (activeItemsCount ?? 0) * costPerItem;
  const payingUsers    = activeCount ?? 0;
  const plaidPerPayingUser = payingUsers > 0 ? plaidMonthly / payingUsers : null;

  // MRR estimate from `active` subs only. Trialing has no revenue yet,
  // past_due is provisional, legacy_free is $0 by design.
  const mrrCents = (subs ?? []).reduce((sum, s) => {
    if (s.plan === "monthly") return sum + PRICE_MONTHLY * 100;
    if (s.plan === "annual")  return sum + Math.round((PRICE_ANNUAL * 100) / 12);
    return sum;
  }, 0);

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Platform overview</h1>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        <Stat label="Total users" value={String(totalUsers ?? 0)} />
        <Stat label="Active subs" value={String(activeCount ?? 0)} />
        <Stat label="In trial"    value={String(trialingCount ?? 0)} />
        <Stat label="Est. MRR"    value={`$${(mrrCents / 100).toFixed(0)}`} />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        <SubStat label="Past due"  value={pastDueCount ?? 0}  tone="warn" />
        <SubStat label="Cancelled" value={cancelledCount ?? 0} tone="bad" />
        <Link href="/admin/subscriptions" className="md:col-span-2 bg-stone-100 dark:bg-gray-800 hover:bg-stone-200 dark:hover:bg-gray-700 rounded-2xl px-5 py-4 transition-colors flex items-center justify-between">
          <span className="text-sm font-semibold text-brand-black dark:text-white">All subscriptions →</span>
        </Link>
      </div>

      {/* Plaid cost panel */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-10">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Plaid cost</h2>
          <p className="text-xs text-slate-400">
            @ ${costPerItem.toFixed(2)}/item — set <code>PLAID_COST_PER_ITEM</code> to refine
          </p>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Stat label="Active items"      value={String(activeItemsCount ?? 0)} />
          <Stat label="Needs reauth"      value={String(needsReauthItemsCount ?? 0)} />
          <Stat label="Est. monthly cost" value={`$${plaidMonthly.toFixed(2)}`} />
          <Stat
            label="Per paying user"
            value={plaidPerPayingUser === null ? "—" : `$${plaidPerPayingUser.toFixed(2)}`}
          />
        </div>
        {(needsReauthItemsCount ?? 0) > 0 && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
            {needsReauthItemsCount} item{needsReauthItemsCount === 1 ? "" : "s"} stuck in
            needs_reauth — these still incur Plaid cost. Consider following up with affected users.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-10">
        <QuickLink href="/admin/clients"  label="My clients"  description="Customers connected via your coach code" />
        <QuickLink href="/admin/coaches"  label="Coaches"      description="All coaches on the platform" />
        <QuickLink href="/admin/users"    label="All users"    description="Every account on the platform" />
      </div>

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Recent signups</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="text-left px-6 py-3">Name</th>
                <th className="text-left px-6 py-3">Email</th>
                <th className="text-left px-6 py-3">Joined</th>
                <th className="text-left px-6 py-3">Onboarded</th>
                <th className="text-left px-6 py-3">Role</th>
              </tr>
            </thead>
            <tbody>
              {(recentProfiles ?? []).map((p) => (
                <tr key={p.id} className="border-t border-stone-100 dark:border-gray-800">
                  <td className="px-6 py-3 text-brand-black dark:text-white">{p.full_name ?? "—"}</td>
                  <td className="px-6 py-3 text-slate-500">{emailMap.get(p.id) ?? "—"}</td>
                  <td className="px-6 py-3 text-slate-500">{formatDate(p.created_at)}</td>
                  <td className="px-6 py-3 text-slate-500">{p.onboarding_completed_at ? "✓" : "—"}</td>
                  <td className="px-6 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 dark:bg-gray-800">{p.role}</span>
                  </td>
                </tr>
              ))}
              {(recentProfiles ?? []).length === 0 && (
                <tr><td colSpan={5} className="px-6 py-8 text-center text-sm text-slate-500">No users yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{label}</p>
      <p className="text-2xl font-bold text-brand-black dark:text-white">{value}</p>
    </div>
  );
}

function SubStat({ label, value, tone }: { label: string; value: number; tone: "ok" | "warn" | "bad" }) {
  const toneClass = tone === "bad" ? "text-rose-600" : tone === "warn" ? "text-amber-600" : "text-emerald-600";
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${toneClass}`}>{value}</p>
    </div>
  );
}

function QuickLink({ href, label, description }: { href: string; label: string; description: string }) {
  return (
    <Link
      href={href}
      className="bg-white dark:bg-gray-900 hover:bg-stone-50 dark:hover:bg-gray-800 rounded-2xl p-5 shadow-sm transition-colors block"
    >
      <p className="text-sm font-bold text-brand-black dark:text-white mb-1">{label} →</p>
      <p className="text-xs text-slate-500">{description}</p>
    </Link>
  );
}

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";

export const metadata: Metadata = {
  title: "Client view",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/**
 * Read-only client view for connected coaches.
 *
 * Gate (in order):
 *   1. Authenticated user
 *   2. Active coach_connection between user and customerId — else 404
 *   3. Render data via the service-role client (RLS would also allow via
 *      is_coach_of, but the service role keeps the query path identical to
 *      /admin/clients/[id] which we'll eventually consolidate into here)
 *
 * Every successful render logs to coach_access_log so the customer can see
 * exactly when their coach looked at their data.
 */
export default async function CoachClientView({
  params,
}: {
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // ── Connection gate ────────────────────────────────────────────────────────
  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok) notFound();

  // ── Log the access ─────────────────────────────────────────────────────────
  void logCoachAccess({
    coachId:    user.id,
    customerId,
    action:     "view_dashboard",
    metadata:   { connection_id: access.connectionId },
  });

  // ── Fetch data via service-role (bypasses RLS for performance / consistency) ─
  const admin = createAdminClient();
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0]!;

  const [
    { data: profile },
    { data: accounts },
    { data: recentTx },
    { data: budgetTotals },
  ] = await Promise.all([
    admin.from("profiles").select("full_name, created_at").eq("id", customerId).maybeSingle(),
    admin.from("accounts").select("id, name, type, subtype, current_balance_cents").eq("user_id", customerId),
    admin.from("transactions")
      .select("id, date, name, merchant_name, amount_cents, categories(name)")
      .eq("user_id", customerId)
      .order("date", { ascending: false })
      .limit(20),
    admin.from("budgets")
      .select("amount_cents")
      .eq("user_id", customerId)
      .eq("month", monthStart),
  ]);

  const totalAssets = (accounts ?? [])
    .filter((a) => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = (accounts ?? [])
    .filter((a) => a.type === "credit" || a.type === "loan")
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const totalBudgeted = (budgetTotals ?? []).reduce((s, b) => s + b.amount_cents, 0);

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10">
      <Link href="/coach" className="text-sm text-brand-green hover:underline">← All clients</Link>

      <header className="mt-6 mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Read-only client view</p>
        <h1 className="text-3xl font-bold text-brand-black dark:text-white">
          {profile?.full_name ?? "(no name set)"}
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Client since {profile?.created_at ? new Date(profile.created_at).toLocaleDateString() : "—"}
        </p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-10">
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Assets</p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalAssets)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Debt</p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalDebt)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
            Budget · {now.toLocaleDateString("en-US", { month: "long" })}
          </p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalBudgeted)}</p>
        </div>
      </div>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Accounts</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          {(accounts ?? []).length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No accounts connected yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs text-slate-500 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Name</th><th className="text-left px-6 py-3">Type</th><th className="text-right px-6 py-3">Balance</th></tr>
              </thead>
              <tbody>
                {(accounts ?? []).map((a) => (
                  <tr key={a.id} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-6 py-3 text-brand-black dark:text-white">{a.name}</td>
                    <td className="px-6 py-3 text-slate-500">{a.subtype}</td>
                    <td className="px-6 py-3 text-right font-medium">{fmt(a.current_balance_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="text-xs text-slate-400 mt-2">
          To see {monthEnd ? "this month's" : "their"} transactions and budget detail, navigate the deeper sections (coming soon).
        </p>
      </section>

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Recent transactions</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          {(recentTx ?? []).length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No transactions yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs text-slate-500 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Date</th><th className="text-left px-6 py-3">Merchant</th><th className="text-left px-6 py-3">Category</th><th className="text-right px-6 py-3">Amount</th></tr>
              </thead>
              <tbody>
                {(recentTx ?? []).map((t) => {
                  const cat = Array.isArray(t.categories) ? t.categories[0] : t.categories;
                  return (
                    <tr key={t.id} className="border-t border-stone-100 dark:border-gray-800">
                      <td className="px-6 py-3 text-slate-500">{t.date}</td>
                      <td className="px-6 py-3 text-brand-black dark:text-white">{t.merchant_name ?? t.name}</td>
                      <td className="px-6 py-3 text-slate-500">{(cat as { name?: string } | null)?.name ?? "—"}</td>
                      <td className="px-6 py-3 text-right font-medium">{fmt(t.amount_cents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

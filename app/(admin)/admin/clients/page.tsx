import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { listConnectedCustomers } from "@/lib/coach/access";

export const metadata: Metadata = {
  title: "Admin · My clients",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * Admin's personal coaching clients.
 *
 * Shows the customers who connected via the admin's coach code — exactly
 * the same query as /coach for any other coach. The admin's coach code is
 * surfaced at the top so it can be shared with new clients.
 */
export default async function AdminClientsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const admin = createAdminClient();
  const [profile, customers, { data: authUsers }] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT coach_connection_code FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ coach_connection_code: string | null }>(),
    listConnectedCustomers(user.id),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);

  const emailMap = new Map((authUsers?.users ?? []).map((u) => [u.id, u.email ?? null]));

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">My Clients</h1>
        <p className="text-sm text-slate-500 mt-2">
          Customers who connected to you using your coach code. These are your personal coaching clients.
        </p>
        {profile?.coach_connection_code && (
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
            Your code:{" "}
            <code className="px-2 py-1 bg-stone-100 dark:bg-gray-800 rounded font-mono text-brand-green">
              {profile.coach_connection_code}
            </code>
          </p>
        )}
      </header>

      {customers.length === 0 ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-10 text-center">
          <p className="text-slate-500 dark:text-slate-400">
            No clients yet. Share your code so a customer can connect via their settings page.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
          <table className="w-full min-w-[520px]">
            <thead className="bg-stone-50 dark:bg-gray-800">
              <tr>
                <th className="text-left text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3">Client</th>
                <th className="text-left text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3">Email</th>
                <th className="text-left text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3">Connected</th>
                <th className="text-right text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.connectionId} className="border-t border-stone-100 dark:border-gray-800">
                  <td className="px-6 py-4 text-sm text-brand-black dark:text-white">{c.fullName ?? "(no name set)"}</td>
                  <td className="px-6 py-4 text-sm text-slate-500">{emailMap.get(c.customerId) ?? "—"}</td>
                  <td className="px-6 py-4 text-sm text-slate-500">{formatDate(c.connectedAt)}</td>
                  <td className="px-6 py-4 text-right">
                    <Link
                      href={`/admin/clients/${c.customerId}`}
                      className="text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
                    >
                      View →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      <p className="mt-6 text-xs text-slate-400">
        Looking for a customer who hasn&apos;t connected with you? Visit{" "}
        <Link href="/admin/users" className="text-brand-green hover:underline">/admin/users</Link>
        {" "}to see every account on the platform; admin can view any user&apos;s data even without an explicit connection.
      </p>
    </div>
  );
}

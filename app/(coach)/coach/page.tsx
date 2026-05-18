import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listConnectedCustomers } from "@/lib/coach/access";

export const metadata: Metadata = {
  title: "Coach · Clients",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export default async function CoachDashboardPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [{ data: profile }, customers] = await Promise.all([
    supabase
      .from("profiles")
      .select("coach_connection_code")
      .eq("id", user.id)
      .single(),
    listConnectedCustomers(user.id),
  ]);

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">
          Your clients
        </h1>
        {profile?.coach_connection_code && (
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
            Your connection code:{" "}
            <code className="px-2 py-1 bg-stone-100 dark:bg-gray-800 rounded font-mono text-brand-green">
              {profile.coach_connection_code}
            </code>{" "}
            — clients enter this on their settings page to connect with you.
          </p>
        )}
      </header>

      {customers.length === 0 ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-10 text-center">
          <p className="text-slate-500 dark:text-slate-400">
            No clients connected yet. Share your code{" "}
            {profile?.coach_connection_code && (
              <strong className="text-brand-green">{profile.coach_connection_code}</strong>
            )}{" "}
            so a customer can connect.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
          <table className="w-full">
            <thead className="bg-stone-50 dark:bg-gray-800">
              <tr>
                <th className="text-left text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3">Client</th>
                <th className="text-left text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3">Connected</th>
                <th className="text-right text-xs font-semibold text-slate-500 uppercase tracking-wider px-6 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.connectionId} className="border-t border-stone-100 dark:border-gray-800">
                  <td className="px-6 py-4 text-sm text-brand-black dark:text-white">
                    {c.fullName ?? "(no name set)"}
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-500">
                    {formatDate(c.connectedAt)}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <Link
                      href={`/coach/${c.customerId}`}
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
      )}
    </div>
  );
}

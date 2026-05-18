import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { listConnectedCustomers } from "@/lib/coach/access";

export const metadata: Metadata = {
  title: "Admin · Coach detail",
  robots: { index: false, follow: false },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Coach profile detail. Shows their connected clients, last active date,
 * total client count, and coach code. Future coaches can be promoted /
 * demoted from here later (write actions not in this section).
 */
export default async function AdminCoachDetailPage({
  params,
}: {
  params: Promise<{ coachId: string }>;
}) {
  const { coachId } = await params;
  const admin = createAdminClient();

  const [{ data: coach }, customers, { data: authUserRes }] = await Promise.all([
    admin.from("profiles")
      .select("id, full_name, role, coach_connection_code, last_active_at, created_at")
      .eq("id", coachId)
      .maybeSingle(),
    listConnectedCustomers(coachId),
    admin.auth.admin.getUserById(coachId),
  ]);

  if (!coach || (coach.role !== "coach" && coach.role !== "admin")) {
    notFound();
  }

  const email = authUserRes?.user?.email ?? "—";

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10">
      <Link href="/admin/coaches" className="text-sm text-brand-green hover:underline">← All coaches</Link>

      <header className="mt-6 mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin · Coach</p>
        <h1 className="text-3xl font-bold text-brand-black dark:text-white">{coach.full_name ?? "(no name set)"}</h1>
        <p className="text-sm text-slate-500 mt-1">
          {email} · {coach.role}
          {coach.coach_connection_code && (
            <> · code <code className="px-1.5 py-0.5 bg-stone-100 dark:bg-gray-800 rounded font-mono text-brand-green">{coach.coach_connection_code}</code></>
          )}
        </p>
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-10">
        <Stat label="Active clients" value={String(customers.length)} />
        <Stat label="Last active"    value={formatDate(coach.last_active_at)} />
        <Stat label="Joined"         value={formatDate(coach.created_at)} />
      </div>

      <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Connected clients</h2>
      <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm">
        {customers.length === 0 ? (
          <p className="px-6 py-8 text-sm text-slate-500 text-center">No active clients.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="text-left px-6 py-3">Client</th>
                <th className="text-left px-6 py-3">Connected</th>
                <th className="text-right px-6 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.connectionId} className="border-t border-stone-100 dark:border-gray-800">
                  <td className="px-6 py-3 text-brand-black dark:text-white">{c.fullName ?? "(no name set)"}</td>
                  <td className="px-6 py-3 text-slate-500">{formatDate(c.connectedAt)}</td>
                  <td className="px-6 py-3 text-right">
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
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{label}</p>
      <p className="text-xl font-bold text-brand-black dark:text-white">{value}</p>
    </div>
  );
}

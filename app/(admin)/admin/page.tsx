import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Admin · Clients",
  robots: { index: false, follow: false },
};

interface ClientRow {
  id: string;
  full_name: string | null;
  status: "invited" | "active" | "paused";
  role: "client" | "admin";
  last_active_at: string | null;
  created_at: string;
}

function formatDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const statusStyles: Record<ClientRow["status"], string> = {
  invited: "bg-amber-50 text-amber-700",
  active: "bg-brand-green-light text-brand-green",
  paused: "bg-stone-100 text-slate-500",
};

export default async function AdminClientsPage() {
  const supabase = await createClient();
  const { data: clients, error } = await supabase
    .from("profiles")
    .select("id, full_name, status, role, last_active_at, created_at")
    .eq("role", "client")
    .order("created_at", { ascending: false })
    .returns<ClientRow[]>();

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
            Admin
          </p>
          <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white leading-tight">
            Clients
          </h1>
        </div>
        <Link
          href="/admin/invites"
          className="inline-block bg-brand-gold text-brand-black font-bold px-5 py-2.5 rounded-xl hover:bg-amber-400 transition-colors text-sm self-start sm:self-auto"
        >
          + Invite a client
        </Link>
      </header>

      {error && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3 mb-6">
          Couldn&apos;t load clients: {error.message}
        </p>
      )}

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
        {!clients || clients.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No clients yet.{" "}
            <Link href="/admin/invites" className="text-brand-green hover:underline">
              Send your first invite →
            </Link>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              <tr>
                <th className="text-left px-6 py-3">Client</th>
                <th className="text-left px-6 py-3">Status</th>
                <th className="text-left px-6 py-3">Joined</th>
                <th className="text-left px-6 py-3">Last active</th>
                <th className="px-6 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-gray-800">
              {clients.map((c) => (
                <tr key={c.id} className="hover:bg-stone-50 dark:hover:bg-gray-800">
                  <td className="px-6 py-4 font-medium text-brand-black dark:text-white">
                    {c.full_name ?? "—"}
                  </td>
                  <td className="px-6 py-4">
                    <span className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${statusStyles[c.status]}`}>
                      {c.status}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-slate-500">{formatDate(c.created_at)}</td>
                  <td className="px-6 py-4 text-slate-500">{formatDate(c.last_active_at)}</td>
                  <td className="px-6 py-4 text-right">
                    <Link
                      href={`/admin/clients/${c.id}`}
                      className="text-brand-green font-semibold hover:text-brand-gold transition-colors"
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

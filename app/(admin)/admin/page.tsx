import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import ClientsTable from "./clients/ClientsTable";

export const metadata: Metadata = {
  title: "Admin · Clients",
  robots: { index: false, follow: false },
};

// Section 4 will fully migrate this page into /coach + /admin per the SaaS
// pivot. For now, keep the local "ClientRow" shape but query the new
// "customer" role value.
interface ClientRow {
  id: string;
  full_name: string | null;
  email: string | null;
  status: "invited" | "active" | "paused";
  role: "user" | "client" | "customer" | "coach" | "admin";
  last_active_at: string | null;
  created_at: string;
}

export default async function AdminClientsPage() {
  const supabase = await createClient();
  const admin = createAdminClient();

  const [{ data: profiles, error }, { data: authUsers }] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, status, role, last_active_at, created_at")
      .in("role", ["customer", "user", "client"])  // legacy values, backfilled by 0021
      .order("created_at", { ascending: false }),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);

  const emailMap = new Map((authUsers?.users ?? []).map(u => [u.id, u.email ?? null]));
  const clients: ClientRow[] = (profiles ?? []).map(p => ({
    ...p,
    email: emailMap.get(p.id) ?? null,
  }));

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
          Couldn&apos;t load clients. Please refresh the page or contact support if the problem persists.
        </p>
      )}

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
        <ClientsTable clients={clients} />
      </div>
    </div>
  );
}

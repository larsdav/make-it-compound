import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import InviteForm from "./InviteForm";

export const metadata: Metadata = {
  title: "Admin · Invites",
  robots: { index: false, follow: false },
};

interface Invite {
  id: string;
  email: string;
  token: string;
  expires_at: string;
  redeemed_at: string | null;
  created_at: string;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default async function AdminInvitesPage() {
  const supabase = await createClient();
  const { data: invites } = await supabase
    .from("invites")
    .select("id, email, token, expires_at, redeemed_at, created_at")
    .order("created_at", { ascending: false })
    .returns<Invite[]>();

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
          Admin
        </p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white leading-tight">
          Invites
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
          Issue an invite link to a new coaching client. The link works once and expires in 14 days.
        </p>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-3xl shadow-sm dark:shadow-none p-8 mb-10">
        <InviteForm />
      </section>

      <h2 className="text-lg font-bold text-brand-black dark:text-white mb-4">Recent invites</h2>
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
        {!invites || invites.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No invites yet.
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              <tr>
                <th className="text-left px-6 py-3">Email</th>
                <th className="text-left px-6 py-3">Status</th>
                <th className="text-left px-6 py-3">Sent</th>
                <th className="text-left px-6 py-3">Expires</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-gray-800">
              {invites.map((inv) => {
                const expired = new Date(inv.expires_at) < new Date();
                const status = inv.redeemed_at
                  ? { label: "Redeemed", class: "bg-brand-green-light text-brand-green" }
                  : expired
                    ? { label: "Expired", class: "bg-stone-100 text-slate-500" }
                    : { label: "Pending", class: "bg-amber-50 text-amber-700" };

                return (
                  <tr key={inv.id} className="hover:bg-stone-50 dark:hover:bg-gray-800">
                    <td className="px-6 py-4 font-medium text-brand-black dark:text-white">{inv.email}</td>
                    <td className="px-6 py-4">
                      <span className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${status.class}`}>
                        {status.label}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-slate-500 dark:text-slate-400">{formatDate(inv.created_at)}</td>
                    <td className="px-6 py-4 text-slate-500 dark:text-slate-400">{formatDate(inv.expires_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

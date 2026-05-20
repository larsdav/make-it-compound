import type { Metadata } from "next";
import { getEnvAsync } from "@/lib/cf-context";
import InviteForm from "./InviteForm";
import InviteTable from "./InviteTable";

export const metadata: Metadata = {
  title: "Admin · Invites",
  robots: { index: false, follow: false },
};

interface Invite {
  id: string;
  email: string;
  token: string;
  first_name: string | null;
  last_name: string | null;
  household_size: number | null;
  expires_at: string;
  redeemed_at: string | null;
  created_at: string;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default async function AdminInvitesPage() {
  const env = await getEnvAsync();
  const { results: invites } = await env.DB_CORE
    .prepare(
      `SELECT id, email, token, first_name, last_name, household_size,
              expires_at, redeemed_at, created_at
       FROM invites
       ORDER BY created_at DESC
       LIMIT 500`,
    )
    .all<Invite>();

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
        <InviteTable invites={invites} />
      </div>
    </div>
  );
}

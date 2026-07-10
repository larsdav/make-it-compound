import type { Metadata } from "next";
import { getEnvAsync } from "@/lib/cf-context";
import InviteForm from "./InviteForm";
import InviteTable from "./InviteTable";
import PageHeader from "@/components/app/PageHeader";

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
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <PageHeader
        eyebrow="Admin"
        title="Invites"
        description="Issue an invite link to a new coaching client. The link works once and expires in 14 days."
      />

      <section className="bg-white dark:bg-ink-800 rounded-3xl shadow-sm dark:shadow-none p-8 mb-10">
        <InviteForm />
      </section>

      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-4">Recent Invites</h2>
      <div className="bg-white dark:bg-ink-800 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
        <InviteTable invites={invites} />
      </div>
    </div>
  );
}

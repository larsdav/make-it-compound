import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { listCoachInvitations } from "@/lib/coach/invitations";
import { getClientLimitState } from "@/lib/coach/limits";
import InviteForm from "./InviteForm";
import ResendButton from "./ResendButton";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

export const metadata: Metadata = {
  title: "Invite a client",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export default async function CoachInvitePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [invitations, limit] = await Promise.all([
    listCoachInvitations(user.id),
    getClientLimitState(user.id),
  ]);

  const pending = invitations.filter((i) => i.status === "pending");
  const past    = invitations.filter((i) => i.status !== "pending");

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Coach"
        title="Invite a Client"
        description={
          <>
            You&apos;re using {limit.active} of {limit.limit} slots on your current plan.
            {" "}
            <Link href="/coach/settings?tab=billing" className="underline">Upgrade →</Link>
          </>
        }
      />

      <section className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-6 mb-10">
        <InviteForm />
      </section>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Pending Invitations</h2>
        {pending.length === 0 ? (
          <p className="text-sm text-slate-500 italic">No pending invitations.</p>
        ) : (
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase text-slate-500">
                <tr>
                  <th className="text-left px-6 py-3">Email</th>
                  <th className="text-left px-6 py-3">Sent</th>
                  <th className="text-left px-6 py-3">Expires</th>
                  <th className="text-right px-6 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {pending.map((i) => (
                  <tr key={i.id} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-6 py-4 text-brand-black dark:text-white">{i.invited_email}</td>
                    <td className="px-6 py-4 text-slate-500">{formatDate(i.created_at)}</td>
                    <td className="px-6 py-4 text-slate-500">{formatDate(i.expires_at)}</td>
                    <td className="px-6 py-4 text-right">
                      <ResendButton invitationId={i.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </section>

      {past.length > 0 && (
        <section>
          <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Past Invitations</h2>
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full min-w-[400px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase text-slate-500">
                <tr>
                  <th className="text-left px-6 py-3">Email</th>
                  <th className="text-left px-6 py-3">Status</th>
                  <th className="text-left px-6 py-3">Sent</th>
                </tr>
              </thead>
              <tbody>
                {past.map((i) => (
                  <tr key={i.id} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-6 py-4 text-brand-black dark:text-white">{i.invited_email}</td>
                    <td className="px-6 py-4 text-slate-500">{i.status}</td>
                    <td className="px-6 py-4 text-slate-500">{formatDate(i.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        </section>
      )}
    </PageShell>
  );
}

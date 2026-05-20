import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { listCoachInvitations } from "@/lib/coach/invitations";
import { getClientLimitState } from "@/lib/coach/limits";
import InviteForm from "./InviteForm";
import { resendCoachInvite } from "./actions";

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
    <div className="max-w-4xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Invite a client</h1>
        <p className="text-sm text-slate-500 mt-2">
          You&apos;re using {limit.active} of {limit.limit} slots on your current plan.
          {" "}
          <Link href="/coach/settings/billing" className="underline">Upgrade →</Link>
        </p>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-10">
        <InviteForm />
      </section>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Pending invitations</h2>
        {pending.length === 0 ? (
          <p className="text-sm text-slate-500 italic">No pending invitations.</p>
        ) : (
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
            <table className="w-full text-sm">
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
                      <form action={resendCoachInvite} className="inline">
                        <input type="hidden" name="invitationId" value={i.id} />
                        <button type="submit" className="text-xs font-semibold text-brand-green hover:underline">
                          Resend
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {past.length > 0 && (
        <section>
          <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Past invitations</h2>
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
            <table className="w-full text-sm">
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
        </section>
      )}
    </div>
  );
}

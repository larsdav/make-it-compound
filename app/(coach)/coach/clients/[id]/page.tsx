import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import ClientView from "@/components/coach/ClientView";
import SessionNotesPanel from "@/components/coach/SessionNotesPanel";
import RealtimeMount from "@/components/portal/RealtimeMount";

export const metadata: Metadata = {
  title: "Client · coach view",
  robots: { index: false, follow: false },
};

/**
 * /coach/clients/[id] — main coach view of a single client.
 *
 * Layout: ClientView (read-only budget / transactions / accounts) on the
 * left, SessionNotesPanel on the right (coach-private, encrypted at rest).
 *
 * Gating: assertCoachAccess + admin-bypass logging, same as /coach/[customerId].
 */
export default async function CoachClientPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: customerId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok) notFound();

  void logCoachAccess({
    coachId:    user.id,
    customerId,
    action:     "view_dashboard",
    isAdmin:    access.isAdminBypass,
    metadata:   { connection_id: access.connectionId, route: "coach/clients" },
  });

  // Session notes only exist for true coaches viewing their own client.
  // Admin bypass viewers don't see notes — that's a privacy boundary the
  // session-notes spec specifically calls out.
  const notes = access.isAdminBypass
    ? []
    : await listSessionNotes(user.id, customerId);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 max-w-6xl mx-auto px-6 lg:px-10 py-6">
      <div className="min-w-0">
        <ClientView
          customerId={customerId}
          backHref="/coach"
          backLabel="All clients"
          isAdminBypass={!!access.isAdminBypass}
        />
      </div>
      <aside className="lg:sticky lg:top-6 self-start">
        {access.isAdminBypass ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl p-6 shadow-sm text-sm text-slate-500">
            Session notes hidden — admin bypass does not include the owning coach&apos;s private notes.
          </div>
        ) : (
          <SessionNotesPanel
            coachId={user.id}
            clientId={customerId}
            initialNotes={notes}
          />
        )}
        <div className="mt-4 text-right">
          <Link href={`/coach/clients/${customerId}/notes`} className="text-xs text-brand-green underline">
            Open full notes →
          </Link>
        </div>
      </aside>

      {/* Realtime: the marketing pitch for Compound for Coaches is a live
          view of the client's real numbers. These three channels keep the
          read-only ClientView in lockstep with what the client is doing —
          new transactions land, account balances refresh, and Plaid health
          flips without the coach hitting reload. RLS scopes events to rows
          the coach is allowed to see via is_coach_of(). */}
      <RealtimeMount
        tables={[
          { table: "transactions", filter: `user_id=eq.${customerId}` },
          { table: "accounts",     filter: `user_id=eq.${customerId}` },
          { table: "plaid_items",  filter: `user_id=eq.${customerId}` },
        ]}
      />
    </div>
  );
}

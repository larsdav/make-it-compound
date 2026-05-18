import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import ClientView from "@/components/coach/ClientView";

export const metadata: Metadata = {
  title: "Client view",
  robots: { index: false, follow: false },
};

/**
 * Coach-facing read-only client view.
 *
 * Gate (in order):
 *   1. Authenticated user
 *   2. assertCoachAccess — admin role bypasses the connection requirement;
 *      coach role requires an active coach_connections row. Either failure
 *      → 404 (not 403) so /coach can't enumerate which customers exist.
 *   3. Log access. Admin views are recorded with an `ADMIN_` action prefix.
 *
 * The page UI is shared with /admin/clients/[customerId] via ClientView.
 */
export default async function CoachClientView({
  params,
}: {
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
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
    metadata:   { connection_id: access.connectionId, route: "coach" },
  });

  return (
    <ClientView
      customerId={customerId}
      backHref="/coach"
      backLabel="All clients"
      isAdminBypass={!!access.isAdminBypass}
    />
  );
}

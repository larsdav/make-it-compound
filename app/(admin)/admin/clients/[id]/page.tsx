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
 * Admin client view — same data + UI as /coach/[customerId], but accessed
 * via the admin section. Admin role grants access regardless of
 * coach_connections state; access is still logged with an `ADMIN_` prefix
 * so the customer sees it in their transparency log.
 */
export default async function AdminClientView({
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
    metadata:   { connection_id: access.connectionId, route: "admin" },
  });

  return (
    <ClientView
      customerId={customerId}
      backHref="/admin/clients"
      backLabel="All clients"
      isAdminBypass={!!access.isAdminBypass}
    />
  );
}

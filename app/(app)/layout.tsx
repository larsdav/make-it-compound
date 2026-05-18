import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { ThemeProvider } from "@/components/portal/ThemeProvider";
import PlaidSyncIndicator from "@/components/portal/PlaidSyncIndicator";
import ReauthBanner from "@/components/portal/ReauthBanner";
import NotificationsBellMount from "@/components/portal/NotificationsBell";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Middleware should have redirected already, but belt-and-suspenders.
  if (!user) redirect("/auth/sign-in");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  return (
    <ThemeProvider>
      <div className="min-h-screen flex bg-brand-cream dark:bg-gray-950">
        <PortalSidebar
          isAdmin={profile?.role === "admin"}
          isCoach={profile?.role === "coach" || profile?.role === "admin"}
          userEmail={user.email ?? ""}
        />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 pb-16 lg:pt-0 lg:pb-0 relative flex flex-col outline-none">
          {/* Re-auth banner — only renders when the user has Plaid items
              in needs_reauth state. Reads from cached plaid_items.status,
              never hits Plaid directly. */}
          <ReauthBanner userId={user.id} />

          {/* Floating sync indicator + notifications bell. The bell hydrates
              with the user's recent notifications + unread count; Realtime
              keeps it live (see NotificationsBellMount). */}
          <div className="absolute top-2 right-4 z-30 lg:top-4 lg:right-6 flex items-center gap-1">
            <PlaidSyncIndicator userId={user.id} />
            <NotificationsBellMount userId={user.id} />
          </div>
          <div className="flex-1">{children}</div>
        </main>
      </div>
    </ThemeProvider>
  );
}

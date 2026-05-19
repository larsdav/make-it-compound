import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { ThemeProvider } from "@/components/portal/ThemeProvider";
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

  // The remote-binding proxy in dev can briefly return Cloudflare's 1105
  // "Temporarily unavailable" HTML right after a deploy. Treat any failure
  // here as "no profile data" — the layout still renders, and downstream
  // pages do their own auth/data checks.
  let profile: { role: string } | null = null;
  try {
    const env = await getEnvAsync();
    profile = await env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string }>();
  } catch (err) {
    console.error("[(app)/layout] profile lookup failed:", err instanceof Error ? err.message : err);
  }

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
            <NotificationsBellMount userId={user.id} />
          </div>
          <div className="flex-1">{children}</div>
        </main>
      </div>
    </ThemeProvider>
  );
}

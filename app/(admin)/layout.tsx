import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import PortalSidebar from "@/components/portal/PortalSidebar";
import NotificationsBellMount from "@/components/portal/NotificationsBell";
import { ThemeProvider } from "@/components/portal/ThemeProvider";
import IdleWatcher from "@/components/portal/IdleWatcher";
import { logger } from "@/lib/log";

const log = logger.child({ module: "admin.layout" });

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  // Fail closed if the proxy briefly returns Cloudflare's 1105 HTML —
  // treat any error as "not admin" and bounce to /app.
  let profile: { role: string; full_name: string | null; avatar_r2_key: string | null } | null = null;
  try {
    const env = await getEnvAsync();
    profile = await env.DB_CORE
      .prepare("SELECT role, full_name, avatar_r2_key FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string; full_name: string | null; avatar_r2_key: string | null }>();
  } catch (err) {
    log.error("profile_lookup_failed", { err });
  }

  if (profile?.role !== "admin") redirect("/app");

  return (
    <ThemeProvider>
      <IdleWatcher />
      <div className="min-h-screen flex bg-stone-50 dark:bg-gray-950">
        <PortalSidebar
          isAdmin
          isCoach
          userEmail={user.email ?? ""}
          userFullName={profile.full_name}
          avatarKey={profile.avatar_r2_key}
        />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 lg:pt-0 outline-none relative">
          <div className="absolute top-2 right-4 z-30 lg:top-4 lg:right-6">
            <NotificationsBellMount userId={user.id} />
          </div>
          {children}
        </main>
      </div>
    </ThemeProvider>
  );
}

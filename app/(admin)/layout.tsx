import { Suspense } from "react";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getEnvAsync } from "@/lib/cf-context";
import { getRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile, type RequestProfile } from "@/lib/auth/request-profile";
import PortalSidebar from "@/components/portal/PortalSidebar";
import NotificationsBellMount from "@/components/portal/NotificationsBell";
import { ThemeProvider, type Theme } from "@/components/portal/ThemeProvider";
import PortalThemeScript from "@/components/portal/PortalThemeScript";
import IdleWatcher from "@/components/portal/IdleWatcher";
import StaleDeploymentWatcher from "@/components/portal/StaleDeploymentWatcher";
import { Skeleton } from "@/components/ui/skeleton";
import { logger } from "@/lib/log";

const log = logger.child({ module: "admin.layout" });

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const h = await headers();
  const rawTheme = h.get("x-mic-theme");
  const initialTheme: Theme | undefined =
    rawTheme === "dark" || rawTheme === "light" || rawTheme === "system"
      ? rawTheme
      : undefined;

  const user = await getRequestUser();
  if (!user) redirect("/login");

  // Role + display fields from the middleware-stamped profile header (no D1
  // read). Fall back to a direct read if the header is missing; fail closed
  // on a transient proxy hiccup — any error → "not admin" → bounce to /app.
  let profile: RequestProfile | null = await getRequestProfile();
  if (!profile) {
    try {
      const env = await getEnvAsync();
      const row = await env.DB_CORE
        .prepare("SELECT role, full_name, avatar_r2_key FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ role: string | null; full_name: string | null; avatar_r2_key: string | null }>();
      if (row) {
        profile = {
          role:              row.role,
          fullName:          row.full_name,
          avatarR2Key:       row.avatar_r2_key,
          preferredTimezone: null,
          householdId:       null,
        };
      }
    } catch (err) {
      log.error("profile_lookup_failed", { err });
    }
  }

  // Defense-in-depth second layer (LIFE-4): like the middleware gate and the
  // /api/admin isPlatformAdmin() helper, /admin requires BOTH
  // profiles.role='admin' AND the verified email matching ADMIN_EMAIL — and
  // fails CLOSED when ADMIN_EMAIL is unset. Role alone is never sufficient:
  // there is only ever one platform admin, and a missing env var must not
  // widen this gate to role-only.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const isAdminEmail = !!adminEmail && user.email?.toLowerCase() === adminEmail;
  if (profile?.role !== "admin" || !isAdminEmail) redirect("/app");

  return (
    <ThemeProvider initialTheme={initialTheme}>
      {/* Pre-paint dark-class stamp — replaces the root layout's headers()-based
          html class (removed 2026-07-08; it forced the whole app dynamic). */}
      <PortalThemeScript />
      <IdleWatcher />
      <StaleDeploymentWatcher />
      <div className="min-h-screen flex bg-stone-50 dark:bg-ink-900">
        <PortalSidebar
          isAdmin
          isCoach
          userEmail={user.email ?? ""}
          userFullName={profile.fullName}
          avatarKey={profile.avatarR2Key}
        />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 lg:pt-0 outline-none relative">
          {/* Suspense-wrapped so the bell's D1 read can't block the shell/
              route from streaming; fallback is a dimension-matched circle
              (h-9 w-9 = the rendered button's w-5 icon + p-2 padding) so
              nothing shifts when the real bell pops in. */}
          <div className="absolute top-2 right-4 z-30 lg:top-4 lg:right-6">
            <Suspense fallback={<Skeleton rounded="full" className="h-9 w-9" tone="subtle" />}>
              <NotificationsBellMount userId={user.id} />
            </Suspense>
          </div>
          {children}
        </main>
      </div>
    </ThemeProvider>
  );
}

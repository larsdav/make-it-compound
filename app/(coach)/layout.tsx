import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { getEnvAsync } from "@/lib/cf-context";
import { getRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile } from "@/lib/auth/request-profile";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import PortalSidebar from "@/components/portal/PortalSidebar";
import NotificationsBellMount from "@/components/portal/NotificationsBell";
import { ThemeProvider, type Theme } from "@/components/portal/ThemeProvider";
import PortalThemeScript from "@/components/portal/PortalThemeScript";
import IdleWatcher from "@/components/portal/IdleWatcher";
import StaleDeploymentWatcher from "@/components/portal/StaleDeploymentWatcher";
import { Skeleton } from "@/components/ui/skeleton";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.layout" });

/**
 * /coach/* gate.
 *
 * Three layers, in order:
 *   1. Auth — unauthenticated → /login
 *   2. Role — anyone who isn't coach/admin gets 404 (anti-enumeration)
 *   3. Approval + subscription — coaches without an approved coach_profiles
 *      row or without an active coach_subscriptions row are sent to
 *      /coach/onboarding. Admins bypass both checks.
 *
 * Whitelisted paths that should be reachable WITHOUT an active subscription
 * (so the coach can pay or read their own status):
 *   • /coach/onboarding — plan selection
 *   • /coach/settings   — profile + billing tabs (billing tab has the checkout)
 */
const SUBSCRIPTION_OPTIONAL_PATHS = [
  "/coach/onboarding",
  "/coach/settings",
];

export default async function CoachLayout({ children }: { children: React.ReactNode }) {
  const hdrs = await headers();
  const rawTheme = hdrs.get("x-mic-theme");
  const initialTheme: Theme | undefined =
    rawTheme === "dark" || rawTheme === "light" || rawTheme === "system"
      ? rawTheme
      : undefined;

  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  // Role comes from the middleware-stamped profile header (no D1 read). Fall
  // back to a direct read only if the header is missing; fail closed on a
  // transient proxy hiccup — any error → "no role" → notFound() below
  // (anti-enumeration).
  let profile: { role: string | null; fullName: string | null; avatarR2Key: string | null } | null =
    await getRequestProfile();
  if (!profile) {
    try {
      const row = await env.DB_CORE
        .prepare("SELECT role, full_name, avatar_r2_key FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ role: string | null; full_name: string | null; avatar_r2_key: string | null }>();
      if (row) {
        profile = { role: row.role, fullName: row.full_name, avatarR2Key: row.avatar_r2_key };
      }
    } catch (err) {
      log.error("profile_lookup_failed", { userId: user.id, err });
    }
  }

  if (profile?.role !== "coach" && profile?.role !== "admin") {
    notFound();
  }

  // Admin bypass — admin can browse /coach/* without any coach setup.
  if (profile.role !== "admin") {
    const cp = await env.DB_CORE
      .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ application_status: string }>();
    if (!cp || cp.application_status !== "approved") {
      // Approved-coach hasn't been set up — treat as enumeration attempt.
      notFound();
    }

    const sub = await getCoachSubscriptionState(user.id);
    if (!sub.hasActive) {
      const hdrs = await headers();
      const path = hdrs.get("x-invoke-path") ?? hdrs.get("x-pathname") ?? "";
      const onWhitelist = SUBSCRIPTION_OPTIONAL_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
      if (!onWhitelist) redirect("/coach/onboarding");
    }
  }

  return (
    <ThemeProvider initialTheme={initialTheme}>
      {/* Pre-paint dark-class stamp — replaces the root layout's headers()-based
          html class (removed 2026-07-08; it forced the whole app dynamic). */}
      <PortalThemeScript />
      <IdleWatcher />
      <StaleDeploymentWatcher />
      <div className="min-h-screen flex bg-stone-50 dark:bg-ink-900">
        <PortalSidebar
          isAdmin={profile.role === "admin"}
          isCoach={profile.role === "coach" || profile.role === "admin"}
          userEmail={user.email ?? ""}
          userFullName={profile.fullName ?? null}
          avatarKey={profile.avatarR2Key ?? null}
        />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 lg:pt-0 outline-none relative flex flex-col">
          {/* Notifications bell — single mount, positioned responsively.
              Mobile: fixed into the existing top bar. Desktop: an in-flow
              sticky utility bar that owns the bell so it never overlaps a
              page's own top-right header action. Mirrors app/(app)/layout.tsx.
              Suspense-wrapped so the bell's D1 read can't block the shell/
              route from streaming; fallback is a dimension-matched circle
              (h-9 w-9 = the rendered button's w-5 icon + p-2 padding) so
              nothing shifts when the real bell pops in. */}
          <div className="fixed top-[10px] right-[104px] z-50 flex items-center gap-1 lg:sticky lg:top-0 lg:right-auto lg:z-30 lg:h-14 lg:px-8 lg:justify-end lg:border-b lg:border-stone-200/70 lg:bg-stone-50/80 lg:backdrop-blur-sm dark:lg:border-white/5 dark:lg:bg-ink-900/80">
            <Suspense fallback={<Skeleton rounded="full" className="h-9 w-9" tone="subtle" />}>
              <NotificationsBellMount userId={user.id} />
            </Suspense>
          </div>
          <div className="flex-1">{children}</div>
        </main>
      </div>
    </ThemeProvider>
  );
}

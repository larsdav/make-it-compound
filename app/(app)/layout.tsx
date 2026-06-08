import { headers } from "next/headers";
import { getEnvAsync } from "@/lib/cf-context";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile, type RequestProfile } from "@/lib/auth/request-profile";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { getBrandingForClient } from "@/lib/coach/branding";
import { r2Url } from "@/lib/r2-public-url";
import { ThemeProvider, type Theme } from "@/components/portal/ThemeProvider";
import ReauthBanner from "@/components/portal/ReauthBanner";
import NotificationsBellMount from "@/components/portal/NotificationsBell";
import IdleWatcher from "@/components/portal/IdleWatcher";
import TimezoneSync from "@/components/portal/TimezoneSync";
import ServiceWorkerRegister from "@/components/pwa/ServiceWorkerRegister";
import InstallPrompt from "@/components/pwa/InstallPrompt";
import { logger } from "@/lib/log";

const log = logger.child({ module: "app.layout" });

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Read theme from the middleware-stamped header so ThemeProvider can
  // initialize with the correct value server-side, matching the `dark` class
  // already applied to <html> by the root layout.
  const h = await headers();
  const rawTheme = h.get("x-mic-theme");
  const initialTheme: Theme | undefined =
    rawTheme === "dark" || rawTheme === "light" || rawTheme === "system"
      ? rawTheme
      : undefined;

  // Identity comes from the middleware-verified `x-mic-user-id` header (no
  // Supabase round-trip); redirects to sign-in if absent. Middleware should
  // have redirected already, but this is belt-and-suspenders.
  const user = await requireRequestUser();

  // Profile comes from the middleware-stamped `x-mic-profile` header — no D1
  // round-trip on the hot path. Fall back to a direct read only when the
  // header is missing (e.g. the dev binding race where middleware soft-skips
  // its profile pre-check). On that fallback the remote-binding proxy can
  // briefly return Cloudflare's 1105 HTML right after a deploy, so any failure
  // is treated as "no profile data" — the layout still renders and downstream
  // pages do their own auth/data checks.
  let profile: RequestProfile | null = await getRequestProfile();
  if (!profile) {
    try {
      const env = await getEnvAsync();
      const row = await env.DB_CORE
        .prepare("SELECT role, full_name, avatar_r2_key, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ role: string | null; full_name: string | null; avatar_r2_key: string | null; preferred_timezone: string | null }>();
      if (row) {
        profile = {
          role:              row.role,
          fullName:          row.full_name,
          avatarR2Key:       row.avatar_r2_key,
          preferredTimezone: row.preferred_timezone,
          householdId:       null,
        };
      }
    } catch (err) {
      log.error("profile_lookup_failed", { userId: user.id, err });
    }
  }

  // Pro-tier coach white-label — surfaces in the client sidebar (logo + name +
  // tagline) and recolors the portal accent. Null for everyone whose coach
  // isn't on Pro (or isn't connected).
  const coachBranding = await getBrandingForClient(user.id).catch(() => null);
  const coachLogoUrl = coachBranding?.logoR2Key ? r2Url(coachBranding.logoR2Key) : null;

  // Override `--brand-accent` at the portal root so every `bg-brand-green` /
  // `text-brand-green` utility repaints to the coach's color without touching
  // individual classnames. The `brand-green` theme token resolves to
  // `var(--brand-accent)` (see app/globals.css) precisely so this cascade
  // works under Tailwind v4 `@theme inline`, which otherwise bakes literals
  // into utilities. Validated #RRGGBB upstream.
  const brandStyle = coachBranding?.brandColor
    ? ({ "--brand-accent": coachBranding.brandColor } as React.CSSProperties)
    : undefined;

  return (
    <ThemeProvider initialTheme={initialTheme}>
      {/* Sidebar Link prefetch (Next's default) warms each route's loading
          boundary + shared shell into the router cache, so a click shows the
          loading.tsx skeleton instantly instead of waiting on a server
          round-trip. Speculation Rules were removed: they only apply to
          full-document navigations, not Next's client-side Link nav, so they
          did nothing for in-app sidebar clicks while masking this delay. */}
      <IdleWatcher />
      <TimezoneSync storedTimezone={profile?.preferredTimezone ?? null} />
      <ServiceWorkerRegister />
      <InstallPrompt />
      <div className="min-h-screen flex bg-brand-cream dark:bg-gray-950" style={brandStyle}>
        <PortalSidebar
          isAdmin={profile?.role === "admin"}
          isCoach={profile?.role === "coach" || profile?.role === "admin"}
          userEmail={user.email ?? ""}
          userFullName={profile?.fullName ?? null}
          avatarKey={profile?.avatarR2Key ?? null}
          coachBranding={
            coachBranding
              ? {
                  displayName:  coachBranding.displayName,
                  brandTagline: coachBranding.brandTagline,
                  logoUrl:      coachLogoUrl,
                }
              : null
          }
        />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 pb-[calc(4rem+env(safe-area-inset-bottom,0px))] lg:pt-0 lg:pb-0 relative flex flex-col outline-none">
          {/* Re-auth banner — only renders when the user has Plaid items
              in needs_reauth state. Reads from cached plaid_items.status,
              never hits Plaid directly. */}
          <ReauthBanner userId={user.id} />

          {/* Notifications bell — single mount, positioned responsively.
              • Mobile: fixed into the existing top bar (z-50 clears the bar's
                z-40). right-[104px] keeps it clear of the ThemeToggle
                (86px + 16px padding = 102px).
              • Desktop: an in-flow sticky utility bar that owns the bell, so
                it can never overlap a page's own top-right header action
                (e.g. the Transactions actions menu) the way the old floating
                `absolute` bell could. The bar stretches full-width inside the
                flex column and provides its own height, pushing content down
                cleanly instead of being painted over. */}
          <div className="fixed top-[10px] right-[104px] z-50 flex items-center gap-1 lg:sticky lg:top-0 lg:right-auto lg:z-30 lg:h-14 lg:px-8 lg:justify-end lg:border-b lg:border-stone-200/70 lg:bg-brand-cream/80 lg:backdrop-blur-sm dark:lg:border-gray-800/60 dark:lg:bg-gray-950/80">
            <NotificationsBellMount userId={user.id} />
          </div>
          <div className="flex-1">{children}</div>
        </main>
      </div>
    </ThemeProvider>
  );
}

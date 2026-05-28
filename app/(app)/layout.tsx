import { redirect } from "next/navigation";
import { headers } from "next/headers";
import Script from "next/script";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { getBrandingForClient } from "@/lib/coach/branding";
import { ThemeProvider } from "@/components/portal/ThemeProvider";
import ReauthBanner from "@/components/portal/ReauthBanner";
import NotificationsBellMount from "@/components/portal/NotificationsBell";
import IdleWatcher from "@/components/portal/IdleWatcher";
import TimezoneSync from "@/components/portal/TimezoneSync";
import { logger } from "@/lib/log";

const log = logger.child({ module: "app.layout" });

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
  let profile: { role: string; full_name: string | null; avatar_r2_key: string | null; preferred_timezone: string | null } | null = null;
  try {
    const env = await getEnvAsync();
    profile = await env.DB_CORE
      .prepare("SELECT role, full_name, avatar_r2_key, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string; full_name: string | null; avatar_r2_key: string | null; preferred_timezone: string | null }>();
  } catch (err) {
    log.error("profile_lookup_failed", { err });
  }

  // Pro-tier coach white-label — surfaces in the client sidebar subtitle.
  // Null for everyone whose coach isn't on Pro (or isn't connected).
  const coachBranding = await getBrandingForClient(user.id).catch(() => null);

  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <ThemeProvider>
      {/* Speculation Rules — prerender the top sidebar destinations the
          moment the user signals intent (eager). Cuts navigation latency
          to ~0 on supported Chromium browsers; falls back to normal nav
          everywhere else. Same-origin only, GET only, no third-party cost.
          Eager budget is 2 concurrent prerenders; we list the four most
          common targets in priority order.
          Uses next/script with id so React deduplicates across re-renders;
          avoids "speculationrules inserted but ignored" warning from
          dangerouslySetInnerHTML / innerHTML path. */}
      <Script
        id="speculation-rules"
        type="speculationrules"
        nonce={nonce}
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            prerender: [
              {
                source: "list",
                urls: [
                  "/app",
                  "/app/transactions",
                  "/app/budget",
                  "/app/accounts",
                ],
                eagerness: "conservative",
              },
            ],
            prefetch: [
              {
                source: "document",
                where: { href_matches: "/app/*" },
                eagerness: "moderate",
              },
            ],
          }),
        }}
      />
      <IdleWatcher />
      <TimezoneSync storedTimezone={profile?.preferred_timezone ?? null} />
      <div className="min-h-screen flex bg-brand-cream dark:bg-gray-950">
        <PortalSidebar
          isAdmin={profile?.role === "admin"}
          isCoach={profile?.role === "coach" || profile?.role === "admin"}
          userEmail={user.email ?? ""}
          userFullName={profile?.full_name ?? null}
          avatarKey={profile?.avatar_r2_key ?? null}
          coachBranding={
            coachBranding
              ? { displayName: coachBranding.displayName, brandTagline: coachBranding.brandTagline }
              : null
          }
        />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 pb-[calc(4rem+env(safe-area-inset-bottom,0px))] lg:pt-0 lg:pb-0 relative flex flex-col outline-none">
          {/* Re-auth banner — only renders when the user has Plaid items
              in needs_reauth state. Reads from cached plaid_items.status,
              never hits Plaid directly. */}
          <ReauthBanner userId={user.id} />

          {/* Notifications bell — fixed on mobile so it sits inside the
              top bar (z-50 clears the top bar's z-40); absolute on desktop
              where the sidebar leaves room. right-[104px] on mobile keeps
              it clear of the ThemeToggle (86px + 16px padding = 102px). */}
          <div className="fixed top-[10px] right-[104px] z-50 flex items-center gap-1 lg:absolute lg:top-4 lg:right-6 lg:z-30">
            <NotificationsBellMount userId={user.id} />
          </div>
          <div className="flex-1">{children}</div>
        </main>
      </div>
    </ThemeProvider>
  );
}

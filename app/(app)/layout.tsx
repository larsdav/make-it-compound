import { Suspense } from "react";
import { headers } from "next/headers";
import { getEnvAsync } from "@/lib/cf-context";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile, type RequestProfile } from "@/lib/auth/request-profile";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { getBrandingForClient } from "@/lib/coach/branding";
import { isPlusTier } from "@/lib/billing/tier";
import { r2Url } from "@/lib/r2-public-url";
import { ThemeProvider, type Theme } from "@/components/portal/ThemeProvider";
import PortalThemeScript from "@/components/portal/PortalThemeScript";
import ReauthBanner from "@/components/portal/ReauthBanner";
import NotificationsBellMount from "@/components/portal/NotificationsBell";
import OmniSearch from "@/components/app/OmniSearch";
import IdleWatcher from "@/components/portal/IdleWatcher";
import StaleDeploymentWatcher from "@/components/portal/StaleDeploymentWatcher";
import TimezoneSync from "@/components/portal/TimezoneSync";
import ServiceWorkerRegister from "@/components/pwa/ServiceWorkerRegister";
import InstallPrompt from "@/components/pwa/InstallPrompt";
import SessionFollowListener from "@/components/portal/SessionFollowListener";
import { PaddleScript } from "@/components/billing/PaddleScript";
import PaddleRetainScripts, { extractCspNonce } from "@/components/billing/PaddleRetainScripts";
import { Skeleton } from "@/components/ui/skeleton";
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

  // Per-request CSP nonce for the literal Paddle script tags below. Extracted
  // HERE (this layout is dynamic anyway) and passed down as a prop —
  // PaddleRetainScripts itself must never call headers(), or the statically-
  // prerendered marketing homepage it also mounts on flips to per-request SSR
  // (see the component's doc comment, 2026-08-01).
  const cspNonce = extractCspNonce(h.get("content-security-policy"));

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

  // Paddle Retain on authenticated pages — enables in-app payment-recovery /
  // term-optimization notifications and Retain's cancellation flows. Public
  // client token + environment from runtime wrangler vars (same read as
  // app/checkout). Best-effort; PaddleScript no-ops when the token is unset.
  const paddleToken = process.env.PADDLE_CLIENT_TOKEN ?? "";
  const paddleEnv: "sandbox" | "production" =
    (process.env.PADDLE_ENV ?? "sandbox") === "production" ? "production" : "sandbox";

  // Coach white-label branding, the Plus-tier flag, and the Paddle customer-id
  // lookup are three INDEPENDENT reads on every /app/* render — none depends
  // on another's result — so fan them out with Promise.all instead of three
  // sequential await round-trips. Each keeps its EXACT original failure
  // semantics (own default/catch below), only now resolved concurrently. A
  // single hoisted getEnvAsync() feeds the Plus-tier + Paddle-ref reads;
  // getBrandingForClient resolves its own env internally (unchanged, still a
  // second internal getEnvAsync() call inside that helper).
  const env = await getEnvAsync();
  const [coachBranding, isPlus, paddleCustomerId] = await Promise.all([
    // Pro-tier coach white-label — surfaces in the client sidebar (logo + name
    // + tagline). Null for everyone whose coach isn't on Pro (or isn't
    // connected). The full-app accent repaint was removed in migration 0081 —
    // too much blast radius (a bad color turned a client's whole portal
    // off-brand).
    getBrandingForClient(user.id).catch(() => null),
    // Compound Plus tier — drives the "Plus" badge on gated nav items (Ask,
    // Retirement) for base users. Cache-first (gate KV), so a cheap read.
    // Default to Plus (no badge) on any failure so we never mis-badge a
    // paying user.
    isPlusTier(user.id, env).catch((err) => {
      log.error("plus_tier_lookup_failed", { userId: user.id, err });
      return true;
    }),
    // Retain requires the viewer's Paddle CUSTOMER id (`ctm_…`) on
    // authenticated pages to target in-app notifications/cancellation flows
    // at the right customer. It's null until first checkout (free-trial
    // users) — PaddleScript then inits without `pwCustomer`. Best-effort;
    // never blocks the layout. Only runs when a Paddle token is configured —
    // the same precondition the old sequential code guarded with `if
    // (paddleToken)`, replicated here as a ternary so the query is skipped
    // entirely (no wasted branch in the Promise.all) when there's no token.
    paddleToken
      ? env.DB_CORE
          .prepare("SELECT billing_customer_ref FROM subscriptions WHERE user_id = ? LIMIT 1")
          .bind(user.id)
          .first<{ billing_customer_ref: string | null }>()
          .then((sub) => sub?.billing_customer_ref ?? null)
          .catch((err) => {
            log.error("paddle_customer_lookup_failed", { userId: user.id, err });
            return null;
          })
      : Promise.resolve<string | null>(null),
  ]);
  const coachLogoUrl = coachBranding?.logoR2Key ? r2Url(coachBranding.logoR2Key) : null;

  return (
    <ThemeProvider initialTheme={initialTheme}>
      {/* Pre-paint dark-class stamp — replaces the root layout's headers()-based
          html class (removed 2026-07-08; it forced the whole app dynamic). */}
      <PortalThemeScript />
      {/* Sidebar Link prefetch (Next's default) warms each route's loading
          boundary + shared shell into the router cache, so a click shows the
          loading.tsx skeleton instantly instead of waiting on a server
          round-trip. Speculation Rules were removed: they only apply to
          full-document navigations, not Next's client-side Link nav, so they
          did nothing for in-app sidebar clicks while masking this delay. */}
      <IdleWatcher />
      <StaleDeploymentWatcher />
      <TimezoneSync storedTimezone={profile?.preferredTimezone ?? null} />
      <SessionFollowListener />
      <ServiceWorkerRegister />
      <InstallPrompt />
      <div className="min-h-screen flex bg-brand-cream dark:bg-ink-900">
        <PortalSidebar
          isAdmin={profile?.role === "admin"}
          isCoach={profile?.role === "coach" || profile?.role === "admin"}
          isPlus={isPlus}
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
              never hits Plaid directly. Suspense-wrapped so its D1 read
              can't block the rest of the shell (or the route's own
              loading.tsx) from streaming; null fallback matches its own
              default (no-reauth-needed) render exactly, so there's no
              layout shift in the common case. */}
          <Suspense fallback={null}>
            <ReauthBanner userId={user.id} />
          </Suspense>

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
          <div className="fixed top-[10px] right-[104px] z-50 flex items-center gap-1 lg:sticky lg:top-0 lg:right-auto lg:z-30 lg:h-14 lg:px-8 lg:justify-end lg:border-b lg:border-stone-200/70 lg:bg-brand-cream/80 lg:backdrop-blur-sm dark:lg:border-white/5 dark:lg:bg-ink-900/80">
            {/* Suspense-wrapped so the bell's D1 read (notifications +
                unread count) can't block the shell/route from streaming.
                Fallback is a dimension-matched circle (h-9 w-9 = the
                rendered button's w-5 icon + p-2 padding) so nothing shifts
                when the real bell pops in. */}
            {/* OmniSearch (2026-07-14) — desktop-only trigger (its own
                `hidden lg:flex`), so the mobile fixed bar's measured offsets
                are untouched. Cmd+K works globally once mounted. */}
            <OmniSearch />
            <Suspense fallback={<Skeleton rounded="full" className="h-9 w-9" tone="subtle" />}>
              <NotificationsBellMount userId={user.id} />
            </Suspense>
          </div>
          <div className="flex-1">{children}</div>
        </main>
      </div>
      {/* Literal paddle.js + ProfitWell loader tags (moved out of the root
          layout 2026-07-07; moved to the END of the tree 2026-08-01 so the
          preload scanner discovers paddle.js only after the portal's own
          critical chunks are queued) — PaddleScript's initializePaddle reuses
          the window.Paddle global these set (no double load; its tag
          discovery is querySelector-based, order-independent). Neither
          renders visible DOM — zero layout shift from the reorder. */}
      <PaddleRetainScripts cspNonce={cspNonce} />
      <PaddleScript token={paddleToken} environment={paddleEnv} pwCustomerId={paddleCustomerId} />
    </ThemeProvider>
  );
}

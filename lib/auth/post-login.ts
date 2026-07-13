import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAuditLog, auditAction } from "@/lib/audit";
import { getAccessTokenUnverified, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { ensureUserBootstrap } from "@/lib/auth/bootstrap";
import { redeemInvitation } from "@/lib/coach/invitations";
import { redeemHouseholdInvitation } from "@/lib/household";
import { getEnvAsync } from "@/lib/cf-context";
import { track } from "@/lib/analytics/track";
import {
  ATTRIBUTION_COOKIE,
  HDYHAU_COOKIE,
  parseAttributionCookie,
  isHdyhauValue,
} from "@/lib/attribution";
import { REFERRAL_COOKIE } from "@/lib/referrals";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.post-login" });

const COACH_INVITE_COOKIE     = "mic_invite_token";
const HOUSEHOLD_INVITE_COOKIE = "mic_household_invite";

/**
 * Shared post-authentication bootstrap + redirect logic.
 *
 * Called once a session has been established — either by the PKCE
 * `exchangeCodeForSession` path (/auth/callback) or the token-hash
 * `verifyOtp` path (/auth/confirm). Both magic-link entry points must run
 * the SAME profile bootstrap, session recording, default-seed, invite
 * redemption, and MFA gating, so it lives here to prevent the two routes
 * drifting (the action↔route drift risk called out in CLAUDE.md).
 *
 * Assumes the Supabase SDK has already written the session cookies via the
 * `setAll` callback on whichever client the caller passed in.
 */
export async function completePostAuth(
  request: NextRequest,
  supabase: SupabaseClient,
  origin: string,
  next: string,
): Promise<NextResponse> {
  const { data: { user } } = await supabase.auth.getUser();

  if (user) {
    void writeAuditLog(request, { userId: user.id, action: "auth.login", success: true });
    try {
      track(await getEnvAsync(), "login_completed", { userId: user.id });
    } catch { /* analytics is best-effort */ }

    // Bootstrap a profiles row for first-time sign-ins. The old Supabase
    // setup had a Postgres trigger that did this on auth.users insert;
    // that doesn't exist in D1 so we do it explicitly here. Idempotent via
    // INSERT OR IGNORE — existing profile rows are untouched.
    //
    // recordSignIn runs inside this same block (after the INSERT OR IGNORE)
    // because active_sessions has a FK → profiles(id). On first sign-in the
    // profile row must exist before we insert into active_sessions or D1
    // will reject the insert with a FK constraint error.
    let profileCreated = false;
    try {
      const env = await getEnvAsync();
      // Profile row + free-trial subscription. Shared with the mobile boot
      // endpoint via ensureUserBootstrap so the FK-critical insert + trial
      // can't drift between the two transports. seedDefaultsOnCreate:false —
      // web seeds defaults on EVERY login further down (re-seeds undismissed
      // defaults), so letting the helper also seed would double-seed.
      ({ profileCreated } = await ensureUserBootstrap(env, { id: user.id, email: user.email ?? null }, { seedDefaultsOnCreate: false }));

      // Backfill / refresh the denormalized email (migration 0073) for any
      // existing row whose stored email is missing or stale. Cheap idempotent
      // write that keeps the D1 mirror in step with Supabase on every login,
      // and self-heals every legacy row the moment its owner signs in.
      if (user.email) {
        await env.DB_CORE
          .prepare(
            "UPDATE profiles SET email = ? WHERE id = ? AND (email IS NULL OR email <> ?)",
          )
          .bind(user.email, user.id, user.email)
          .run()
          .catch((err: unknown) => log.error("backfillEmail_failed", { userId: user.id, err }));
      }

      // Record this device + Supabase session in our active_sessions mirror
      // so the user can see + revoke it from /app/settings. Must run after the
      // profiles INSERT above because active_sessions has a FK → profiles(id).
      try {
        const accessToken = await getAccessTokenUnverified(supabase);
        let supabaseSid: string | null = null;
        if (accessToken) {
          const parts = accessToken.split(".");
          if (parts.length >= 2) {
            try {
              const payload = JSON.parse(
                atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/")),
              ) as { session_id?: string };
              supabaseSid = payload.session_id ?? null;
            } catch { /* malformed JWT — fall through */ }
          }
        }
        const ip =
          request.headers.get("cf-connecting-ip") ??
          request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
          null;
        const { recordSignIn } = await import("@/lib/sessions");
        await recordSignIn(env.DB_CORE, {
          userId:    user.id,
          supabaseSid,
          ip,
          userAgent: request.headers.get("user-agent"),
        });
      } catch (err) {
        log.error("recordSignIn_failed", { userId: user.id, err });
      }

      // Seed the default category list. Idempotent — only inserts categories
      // the user doesn't already have by name. Catches users who landed here
      // before the default-seed shipped.
      const { seedDefaultCategories } = await import("@/lib/onboarding/default-categories");
      const seedResult = await seedDefaultCategories(user.id, env.DB_CORE).catch((err) => {
        log.error("seedDefaultCategories_failed", { userId: user.id, err });
        return { inserted: 0 };
      });
      // A pre-seed request may have cached an empty/partial category list; a
      // real seed (inserted > 0) must bust it (categories-cache.ts contract).
      if (seedResult.inserted > 0) {
        const { invalidateCategoriesForUser } = await import("@/lib/categories-cache");
        await invalidateCategoriesForUser(user.id, env).catch((err) => {
          log.error("seed_categories_invalidate_failed", { userId: user.id, err });
        });
      }

      // Seed the default merchant-rule list AFTER categories so the rules
      // can reference category ids by name. Lets Plaid sync auto-categorize
      // common merchants (Starbucks, Netflix, Amazon, etc.) without an AI
      // round-trip.
      const { seedDefaultCategoryRules } = await import("@/lib/onboarding/default-category-rules");
      await seedDefaultCategoryRules(user.id, env.DB_CORE).catch((err) => {
        log.error("seedDefaultCategoryRules_failed", { userId: user.id, err });
      });

      // Backfill the MIC-XXXXXX code for any coach or admin missing one.
      // Brand-new approved coaches get this via approveCoachApplication; the
      // self-heal below covers admins and any legacy rows from the migration.
      try {
        const row = await env.DB_CORE
          .prepare("SELECT role, coach_connection_code FROM profiles WHERE id = ? LIMIT 1")
          .bind(user.id)
          .first<{ role: string | null; coach_connection_code: string | null }>();
        if (
          row &&
          (row.role === "coach" || row.role === "admin") &&
          !row.coach_connection_code
        ) {
          const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
          for (let attempt = 0; attempt < 5; attempt++) {
            const buf = crypto.getRandomValues(new Uint8Array(6));
            let code = "MIC-";
            for (let i = 0; i < 6; i++) code += ALPHABET[buf[i]! % ALPHABET.length];
            try {
              await env.DB_CORE
                .prepare(
                  "UPDATE profiles SET coach_connection_code = ? " +
                  "WHERE id = ? AND coach_connection_code IS NULL",
                )
                .bind(code, user.id)
                .run();
              break;
            } catch {
              // unique-collision on coach_connection_code — retry
            }
          }
        }
      } catch (err) {
        log.error("backfillConnectionCode_failed", { userId: user.id, err });
      }

      // Backfill unsubscribe_token for any existing user who has none
      // (all users created before this fix). Used by /unsubscribe?token=…
      try {
        const profileRow = await env.DB_CORE
          .prepare("SELECT unsubscribe_token FROM profiles WHERE id = ? LIMIT 1")
          .bind(user.id)
          .first<{ unsubscribe_token: string | null }>();
        if (!profileRow?.unsubscribe_token) {
          const token = Array.from(
            crypto.getRandomValues(new Uint8Array(24)),
          ).map(b => b.toString(16).padStart(2, "0")).join("");
          try {
            await env.DB_CORE
              .prepare(
                "UPDATE profiles SET unsubscribe_token = ? WHERE id = ? AND unsubscribe_token IS NULL",
              )
              .bind(token, user.id)
              .run();
          } catch {
            // unique collision — another concurrent login already set it
          }
        }
      } catch (err) {
        log.error("backfillUnsubToken_failed", { userId: user.id, err });
      }
    } catch (err) {
      log.error("ensureProfile_failed", { userId: user.id, err });
    }

    // (The TRIAL_DAYS free-trial bootstrap now runs inside ensureUserBootstrap
    // above, alongside the profile insert — same idempotent ensureSubscription
    // call, shared with mobile.)

    // Pre-warm the KV-backed caches the next page render will read. Fire-and-
    // forget — never block the redirect on cache warmup. The accounts-lite
    // cache backs the transactions filter dropdown + several hot lookups; if
    // the user goes straight to /app/transactions after auth, it's already
    // hot when the page renders.
    try {
      const env = await getEnvAsync();
      const { getAccountsLiteForUser } = await import("@/lib/accounts-cache");
      void getAccountsLiteForUser(user.id, env).catch((err) => log.warn("accounts_warmup_failed", { userId: user.id, err }));
    } catch (err) {
      log.warn("accounts_warmup_setup_failed", { userId: user.id, err });
    }

    // Coach invitation redemption — if this user signed up via /signup?invite=
    // the page stored the token in an HttpOnly cookie. Consume it now so the
    // coach_connections row is created before the user lands on /app.
    try {
      const cookieStore = await cookies();
      const inviteToken = cookieStore.get(COACH_INVITE_COOKIE)?.value;
      if (inviteToken) {
        cookieStore.set(COACH_INVITE_COOKIE, "", { path: "/", maxAge: 0 });
        const result = await redeemInvitation(inviteToken, user.id);
        void auditAction({
          userId:       user.id,
          action:       result.ok ? "coach.invitation_accepted" : "coach.invitation_rejected",
          resourceType: "coach_invitation",
          success:      result.ok,
          metadata:     { reason: result.reason },
        });
      }
    } catch (err) {
      log.error("coach_invite_redemption_failed", { userId: user.id, err });
    }

    // Household invitation redemption — partner clicked /signup?household_invite=<token>
    // and the signup page stored the token in an HttpOnly cookie.
    try {
      const cookieStore2 = await cookies();
      const householdToken = cookieStore2.get(HOUSEHOLD_INVITE_COOKIE)?.value;
      if (householdToken) {
        cookieStore2.set(HOUSEHOLD_INVITE_COOKIE, "", { path: "/", maxAge: 0 });
        const env = await getEnvAsync();
        const hResult = await redeemHouseholdInvitation(householdToken, user.id, env);
        if (!hResult.ok) {
          log.warn("household_invite_rejected", { userId: user.id, reason: hResult.reason, code: hResult.code });
          // Redemption is silent (it runs mid-callback), so carry the stable
          // code to the dashboard, which renders the HouseholdInviteError
          // banner (Gap 7) instead of dropping the user in with no explanation.
          if (next === "/app" || next.startsWith("/app?")) {
            const sep = next.includes("?") ? "&" : "?";
            next = `${next}${sep}household_invite_error=${encodeURIComponent(hResult.code ?? "invalid_token")}`;
          }
        }
      }
    } catch (err) {
      log.error("household_invite_redemption_failed", { userId: user.id, err });
    }

    // Signup attribution (growth plan WS-1) — one-shot stamp on FIRST profile
    // creation only. `mic_attrib` is written client-side at the visitor's
    // first marketing touch (AttributionCapture); `mic_signup_hdyhau` by the
    // signup actions. Both best-effort: a magic link opened in a different
    // browser simply yields no row. Cookies are cleared once consumed so a
    // later signup on a shared browser can't inherit them.
    try {
      if (profileCreated) {
        const cookieStore = await cookies();
        const attrib = parseAttributionCookie(cookieStore.get(ATTRIBUTION_COOKIE)?.value);
        const rawHdyhau = cookieStore.get(HDYHAU_COOKIE)?.value;
        const hdyhau = rawHdyhau && isHdyhauValue(rawHdyhau) ? rawHdyhau : null;
        if (attrib || hdyhau) {
          const env = await getEnvAsync();
          await env.DB_CORE
            .prepare(
              "INSERT OR IGNORE INTO signup_attribution " +
              "(user_id, utm_source, utm_medium, utm_campaign, referrer_host, landing_path, hdyhau, first_touch_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(
              user.id,
              attrib?.source ?? null,
              attrib?.medium ?? null,
              attrib?.campaign ?? null,
              attrib?.referrerHost ?? null,
              attrib?.landingPath ?? null,
              hdyhau,
              attrib?.firstTouchAt ?? null,
            )
            .run();
          track(env, "signup_attributed", {
            userId: user.id,
            metadata: {
              ...(attrib?.source       ? { source:   attrib.source }       : {}),
              ...(attrib?.medium       ? { medium:   attrib.medium }       : {}),
              ...(attrib?.campaign     ? { campaign: attrib.campaign }     : {}),
              ...(attrib?.referrerHost ? { referrer: attrib.referrerHost } : {}),
              ...(hdyhau               ? { hdyhau }                        : {}),
            },
          });
          if (attrib)    cookieStore.set(ATTRIBUTION_COOKIE, "", { path: "/", maxAge: 0 });
          if (rawHdyhau) cookieStore.set(HDYHAU_COOKIE,      "", { path: "/", maxAge: 0 });
        }
      }
    } catch (err) {
      log.error("signup_attribution_stamp_failed", { userId: user.id, err });
    }

    // Referral stamp (growth WS-9) — /r/<code> parked the code in an HttpOnly
    // cookie; consume it on FIRST profile creation only (an existing user
    // clicking a friend's link can't be referred — the cookie is still
    // cleared). Best-effort: the reward itself is granted later by the Paddle
    // webhook on the referee's first paid charge.
    try {
      const cookieStore = await cookies();
      const refCode = cookieStore.get(REFERRAL_COOKIE)?.value;
      if (refCode) {
        cookieStore.set(REFERRAL_COOKIE, "", { path: "/", maxAge: 0 });
        if (profileCreated) {
          const env = await getEnvAsync();
          const { recordPendingReferral } = await import("@/lib/referrals");
          await recordPendingReferral(env, { code: refCode, refereeUserId: user.id });
        }
      }
    } catch (err) {
      log.error("referral_stamp_failed", { userId: user.id, err });
    }
  }

  // Dev env: we don't FORCE enrollment so test accounts iterate without setting
  // up TOTP — but an account that HAS already enrolled a factor is still
  // challenged below. Dev must not be an MFA-bypass path for an
  // already-protected account (security review 2026-06-25). This only skips the
  // no-factor → enroll redirect; it does NOT skip the AAL2 challenge.
  //
  // Per-account exemption (2026-07-07): `app_metadata.mfa_exempt === true` gets
  // the same enroll-only skip in ANY env. app_metadata is writable solely via
  // the Supabase service-role admin API (never by the user, unlike
  // user_metadata), so the flag can only be stamped by an operator. Exists for
  // store-review/demo accounts — Apple/Google reviewers cannot enroll TOTP.
  // Like dev, it never skips the AAL2 challenge: an exempt account that HAS a
  // factor is still challenged (here and by the middleware MFA gate).
  const skipEnrollPrompt =
    process.env.ENVIRONMENT === "development" ||
    user?.app_metadata?.mfa_exempt === true;

  // Check current assurance level and enrolled factors. If this throws
  // (network drop, Supabase 5xx) we must NOT reject the whole route — the
  // session is already valid, so bouncing to /login here would be a confusing
  // "I clicked my link and got kicked out". Default to the enrollment redirect
  // on failure: the middleware MFA gate re-checks AAL on the next request and
  // will route an enrolled-but-unverified user to /auth/mfa anyway, so the
  // worst case is one extra hop, never a lost session.
  let currentLevel: string | undefined;
  let nextLevel: string | undefined;
  try {
    const { data: aalData } = await getAssuranceLevelQuiet(supabase);
    currentLevel = aalData?.currentLevel ?? undefined;
    nextLevel = aalData?.nextLevel ?? undefined;
  } catch (err) {
    log.error("getAAL_failed", { userId: user?.id, err });
    // In dev we never force enrollment, so an AAL probe failure should land in
    // the app, not at /auth/mfa/enroll. In prod, default to enrollment: the
    // middleware MFA gate re-checks AAL on the next request and routes an
    // enrolled-but-unverified user to /auth/mfa anyway.
    if (skipEnrollPrompt) return NextResponse.redirect(`${origin}${next}`);
    const redirectTo = encodeURIComponent(next);
    return NextResponse.redirect(`${origin}/auth/mfa/enroll?next=${redirectTo}`);
  }

  // Already at AAL2 — no MFA step needed
  if (currentLevel === "aal2") {
    return NextResponse.redirect(`${origin}${next}`);
  }

  // Has enrolled factors but hasn't completed MFA challenge yet
  if (nextLevel === "aal2") {
    const redirectTo = encodeURIComponent(next);
    return NextResponse.redirect(`${origin}/auth/mfa?next=${redirectTo}`);
  }

  // No factors enrolled — send to enrollment. Skipped in dev so test accounts
  // iterate without TOTP; an account that HAS a factor was already challenged
  // by the nextLevel === "aal2" branch above, in dev and prod alike.
  if (skipEnrollPrompt) {
    return NextResponse.redirect(`${origin}${next}`);
  }
  const redirectTo = encodeURIComponent(next);
  return NextResponse.redirect(`${origin}/auth/mfa/enroll?next=${redirectTo}`);
}

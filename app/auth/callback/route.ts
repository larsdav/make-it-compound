import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";

/**
 * Map a Supabase exchange-failure reason to a stable user-facing error
 * code. The page at /auth/sign-in renders a tailored message per code.
 */
function classifyExchangeFailure(message: string, sbCookies: string[]): string {
  const hasVerifier = sbCookies.some((n) => n.includes("code-verifier"));
  if (!hasVerifier) return "link_cross_browser";
  const m = message.toLowerCase();
  if (m.includes("expired"))      return "link_expired";
  if (m.includes("already") || m.includes("used")) return "link_already_used";
  if (m.includes("flow")  || m.includes("pkce"))   return "link_state_lost";
  return "link_invalid";
}
import { createClient } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import { writeAuditLog, auditAction } from "@/lib/audit";
import { ensureSubscription } from "@/lib/subscription";
import { redeemInvitation } from "@/lib/coach/invitations";
import { redeemHouseholdInvitation } from "@/lib/household";
import { getEnvAsync } from "@/lib/cf-context";

const COACH_INVITE_COOKIE     = "mic_invite_token";
const HOUSEHOLD_INVITE_COOKIE = "mic_household_invite";

/**
 * Supabase OTP / magic-link callback.
 * After exchanging the code we check MFA status:
 *   - No factors enrolled  → enroll flow (/auth/mfa/enroll)
 *   - Factor enrolled, AAL1 → verify flow (/auth/mfa)
 *   - Already AAL2          → proceed to `next`
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"));

  if (!code) {
    return NextResponse.redirect(`${origin}/auth/sign-in?error=missing_code`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    // Surface the underlying Supabase reason in Workers tail so recurring
    // "link_invalid" reports can be triaged. The user-facing message stays
    // generic to avoid leaking auth internals — but we include a short
    // correlation id so a user reporting "it doesn't work" can quote the
    // id and support can grep tail logs for the matching entry.
    //
    // Read cookies off the NextRequest directly rather than next/headers
    // `cookies()` — request.cookies works in both the live edge runtime
    // and Jest unit tests without needing a request-store shim.
    const sbCookieEntries = request.cookies
      .getAll()
      .filter((c) => c.name.startsWith("sb-"));
    const sbCookies = sbCookieEntries.map((c) => c.name);
    // Capture value length (NOT value) so we can tell if the verifier cookie
    // is being written empty vs full. A non-zero length here with a
    // pkce_code_verifier_not_found error means the SDK's cookie storage
    // adapter isn't reading our cookies back correctly.
    const verifierEntry = sbCookieEntries.find((c) => c.name.includes("code-verifier"));
    const verifierLen = verifierEntry?.value?.length ?? 0;
    const verifierPrefix = verifierEntry?.value?.slice(0, 8) ?? "";
    const errorId = crypto.randomUUID().slice(0, 8);
    const supabaseErr = error as { status?: number; code?: string; name?: string; message?: string };
    console.error("[auth/callback] exchangeCodeForSession failed:", {
      errorId,
      message: supabaseErr.message,
      code:    supabaseErr.code ?? null,
      status:  supabaseErr.status ?? null,
      name:    supabaseErr.name,
      origin,
      // Don't log the code itself — it's a one-time secret. Hash a prefix
      // so support can correlate to a Supabase log entry without exposure.
      codePrefix:  code.slice(0, 6),
      sbCookies,
      hasVerifier: sbCookies.some((n) => n.includes("code-verifier")),
      verifierLen,
      // First 8 chars of the verifier — a real verifier is 43 base64url
      // chars; if this looks like JSON ('{"') or empty, the value is
      // mangled by something between write and read.
      verifierPrefix,
      ua:          request.headers.get("user-agent")?.slice(0, 120) ?? null,
    });

    // Classify the failure so the user-facing page can show something
    // actionable instead of the generic "expired or already used" message.
    // The mapping is intentionally narrow — we don't want to leak provider
    // internals, just give the user one concrete next step.
    const cause = classifyExchangeFailure(supabaseErr.message ?? "", sbCookies);
    const redirectUrl = new URL("/auth/sign-in", origin);
    redirectUrl.searchParams.set("error", cause);
    redirectUrl.searchParams.set("eid", errorId);
    return NextResponse.redirect(redirectUrl);
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    void writeAuditLog(request, { userId: user.id, action: "auth.login", success: true });

    // Record this device + Supabase session in our active_sessions mirror
    // so the user can see + revoke it from /app/settings. Pull the sid out
    // of the access_token; if anything fails we still proceed — settings UI
    // tolerates a missing row, it just means this device won't show up
    // until the next sign-in.
    try {
      const env = await getEnvAsync();
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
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
        userId:       user.id,
        supabaseSid,
        ip,
        userAgent:    request.headers.get("user-agent"),
      });
    } catch (err) {
      console.error(
        "[auth/callback] recordSignIn failed:",
        err instanceof Error ? err.message : err,
      );
    }

    // Bootstrap a profiles row for first-time sign-ins. The old Supabase
    // setup had a Postgres trigger that did this on auth.users insert;
    // that doesn't exist in D1 so we do it explicitly here. Idempotent via
    // INSERT OR IGNORE — existing profile rows are untouched.
    try {
      const env = await getEnvAsync();
      await env.DB_CORE
        .prepare(
          "INSERT OR IGNORE INTO profiles (id, role, onboarding_step) VALUES (?, 'customer', 0)",
        )
        .bind(user.id)
        .run();

      // Seed the default category list. Idempotent — only inserts categories
      // the user doesn't already have by name. Catches users who landed here
      // before the default-seed shipped.
      const { seedDefaultCategories } = await import("@/lib/onboarding/default-categories");
      await seedDefaultCategories(user.id, env.DB_CORE).catch((err) => {
        console.error(
          "[auth/callback] seedDefaultCategories failed:",
          err instanceof Error ? err.message : err,
        );
      });

      // Seed the default merchant-rule list AFTER categories so the rules
      // can reference category ids by name. Lets Plaid sync auto-categorize
      // common merchants (Starbucks, Netflix, Amazon, etc.) without an AI
      // round-trip.
      const { seedDefaultCategoryRules } = await import("@/lib/onboarding/default-category-rules");
      await seedDefaultCategoryRules(user.id, env.DB_CORE).catch((err) => {
        console.error(
          "[auth/callback] seedDefaultCategoryRules failed:",
          err instanceof Error ? err.message : err,
        );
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
            let code = "MIC-";
            for (let i = 0; i < 6; i++) {
              code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
            }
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
        console.error(
          "[auth/callback] backfillConnectionCode failed:",
          err instanceof Error ? err.message : err,
        );
      }
    } catch (err) {
      console.error(
        "[auth/callback] ensureProfile failed:",
        err instanceof Error ? err.message : err,
      );
    }

    // Bootstrap a 14-day free trial for new self-serve customers. Idempotent —
    // existing users (including the grandfathered legacy_free cohort) keep
    // their current row. We block on this so the subsequent middleware
    // subscription check sees the new row instead of bouncing to /pricing.
    try {
      await ensureSubscription(user.id);
    } catch (err) {
      // Don't fail auth if the subscription bootstrap fails — log it and let
      // the user through; middleware will handle the missing-row case.
      console.error(
        "[auth/callback] ensureSubscription failed:",
        err instanceof Error ? err.message : err,
      );
    }

    // Pre-warm the KV-backed caches the next page render will read. Fire-and-
    // forget — never block the redirect on cache warmup. The accounts-lite
    // cache backs the transactions filter dropdown + several hot lookups; if
    // the user goes straight to /app/transactions after auth, it's already
    // hot when the page renders.
    try {
      const env = await getEnvAsync();
      const { getAccountsLiteForUser } = await import("@/lib/accounts-cache");
      void getAccountsLiteForUser(user.id, env).catch(() => undefined);
    } catch {
      /* never block auth on warmup */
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
      console.error(
        "[auth/callback] coach invite redemption failed:",
        err instanceof Error ? err.message : err,
      );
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
          console.warn("[auth/callback] household invite not redeemed:", hResult.reason);
        }
      }
    } catch (err) {
      console.error(
        "[auth/callback] household invite redemption failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Dev env: MFA enforcement disabled so test accounts can iterate without
  // setting up TOTP. Production keeps the full enroll/challenge gate below.
  if (process.env.ENVIRONMENT === "development") {
    return NextResponse.redirect(`${origin}${next}`);
  }

  // Check current assurance level and enrolled factors
  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const currentLevel = aalData?.currentLevel;
  const nextLevel = aalData?.nextLevel;

  // Already at AAL2 — no MFA step needed
  if (currentLevel === "aal2") {
    return NextResponse.redirect(`${origin}${next}`);
  }

  // Has enrolled factors but hasn't completed MFA challenge yet
  if (nextLevel === "aal2") {
    const redirectTo = encodeURIComponent(next);
    return NextResponse.redirect(`${origin}/auth/mfa?next=${redirectTo}`);
  }

  // No factors enrolled — send to enrollment
  const redirectTo = encodeURIComponent(next);
  return NextResponse.redirect(`${origin}/auth/mfa/enroll?next=${redirectTo}`);
}

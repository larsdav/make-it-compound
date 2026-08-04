# Authentication & Sessions

## Purpose

Authentication is magic-link first (an optional password is a second door —
see "Sign-in (password)"), handled by Supabase. The
middleware enforces session validity, idle/absolute lifetime caps, and human
verification (Turnstile) on every protected request. Optional TOTP MFA adds a
second factor. A short-lived KV profile cache backs the per-request gate.

## Invariants

- **Magic link is the default.** Supabase generates, delivers, and manages
  the session. New users are routed through `/app/onboarding` before the app.
  A password is an OPTIONAL second door (set at signup or in Settings →
  Security) — it never replaces the link, and link sign-in always works.
- **Password policy (2026-06-12): more than 10 characters + lowercase +
  uppercase + digit + symbol.** Canonical source
  `packages/shared/utils/password.ts`, exact web mirror
  `lib/auth/password-policy.ts` (jest sync guard
  `packages/shared/__tests__/password-policy-sync.test.ts`). Enforced
  server-side via `accountPasswordSchema` (`lib/auth/password-schema.ts`) on
  every path that SETS a password; sign-IN never applies it (passwords set
  under an older policy must keep working). Both platforms render the live
  requirements checklist (`components/auth/PasswordRequirements.tsx` web,
  `mobile/components/PasswordRequirements.tsx`) wherever a new password is
  entered.
- **Identity comes from the server session.** `await getUser()` (cookie) or the
  bearer-JWT path in `lib/auth/api-user.ts`. NEVER trust a `user_id` from a body
  or URL param. This is the single most important security invariant — see
  [security.md](security.md).
- **Supabase JWTs are ES256 (asymmetric).** Both Supabase projects sign with
  ES256 signing keys. The server MUST verify via **JWKS**, not an HS256 shared
  secret. The mobile bearer path broke once by assuming HS256 (2026-06-02).
- **Sessions: 120-minute sliding idle window, 12-hour hard absolute cap.**
  Enforced by middleware via the HMAC-signed `mic-activity` cookie, formatted
  `<issued>.<last_active>.<sig>`. Both bounds are enforced; the absolute cap is
  not extended by activity. Cookie HMAC is keyed off `SESSION_TIMEOUT_SECRET`; if
  that secret is unset the check is **bypassed** (dev/test hatch), so prod MUST
  set it.
  - **The absolute cap is anchored on the verified JWT, not the cookie
    (2026-07-01, AUTH-2).** The cookie alone could not hold the 12h ceiling — a
    client that deleted (or corrupted) `mic-activity` used to get a fresh cookie
    with `issued = now`, resetting the absolute clock at will. The middleware
    now derives `sessionStartMs` from the verified Supabase JWT's `amr` claims
    (the EARLIEST auth-method timestamp = when the session actually signed in)
    and passes it into `checkAndRefreshActivity`
    (`lib/session-timeout.ts`). This anchor survives token refreshes (a later
    `amr` entry, e.g. an MFA step-up, doesn't move it) but NOT a genuine
    re-authentication (a new session has new `amr` timestamps ⇒ a new anchor).
    When present it is authoritative for both the absolute-cap check AND the
    `issued` of any minted/refreshed cookie; a **missing or malformed**
    `mic-activity` cookie now re-mints ANCHORED at the real session start
    instead of at `now` — deleting the cookie mid-session no longer resets the
    clock. A **tampered signature** (`bad_signature`) is NOT re-minted — it
    redirects to re-auth, same as an expired/over-cap session, since a bad HMAC
    is a security signal, not routine corruption. Without a locally-verifiable
    JWT on a given request (e.g. the token-refresh window), the check falls
    back to the cookie's own signed `issued`, same as before the anchor existed.
  - **The refreshed cookie is written on the FINAL middleware response
    (2026-07-01).** `response` is re-created several times over the course of
    the middleware (profile-header stamp, Supabase token refresh); a cookie set
    on an earlier instance was silently dropped along with it, which left the
    timeout controls never actually persisting on the common path. The
    middleware now stashes the refreshed cookie value and sets it on `response`
    immediately before the final return.
  - **Deploying this anchor triggers a one-time re-auth wave.** Any session
    whose real sign-in (`amr` earliest timestamp) is already >12h old at deploy
    time will fail the anchored absolute-cap check on its very next request
    (previously it would have kept riding a cookie whose `issued` never
    advanced past a deleted-cookie reset) — expect a burst of
    `session_timeout`/`max_session` redirects immediately after rollout as
    those sessions catch up to the ceiling they were always supposed to have
    hit.
- **Step-up MFA gates destructive actions** (SOC2 CC6.x defense-in-depth on top
  of Supabase's session-long AAL2). Sensitive server actions / routes call
  `requireRecentMfa({ returnTo, maxAgeMs, userId })` and proceed only if the user passed
  a TOTP challenge within `maxAgeMs` (default 5 min), proven by the HMAC-signed
  `mic-mfa-step` cookie (`<unix_ms>.<sig>`, keyed off `STEP_UP_SECRET`, falling
  back to `SESSION_TIMEOUT_SECRET`). **The cookie is bound to the user** — the
  HMAC signs `${ts}:${userId}` (matching the bearer token), so a step-up proof
  minted for one account can't unlock a DIFFERENT signed-in user's sensitive
  action on a shared browser; `requireRecentMfa` fails CLOSED if no `userId` is
  passed (never falls back to an unbound check). The cookie is stamped by
  `stampStepUp(userId)` after every successful TOTP verify / enroll / recovery-code
  consumption; every caller passes the verified-session `userId`.
  **Currently enforced on:** account deletion, MFA factor removal, recovery-code
  regeneration, session revocation, data export, and the admin orphaned-item
  actions (`revokeOrphan` — revokes a user's live Plaid items — and
  `dismissOrphan`, both in `app/(admin)/admin/orphaned-items/actions.ts`;
  added 2026-07-01, audit LIFE-6 — `assertAdmin` alone is not enough for a
  destructive admin action). **MFA factor removal is gated on BOTH clients:**
  web via the `removeAuthenticatorAction` Server Action, mobile via the REST
  mirror `POST /api/auth/mfa/unenroll` (added 2026-07-02) — before that route
  existed the mobile app called `supabase.auth.mfa.unenroll()` DIRECTLY with no
  fresh-MFA proof, letting a wandering AAL2 session drop the only second factor
  and re-bind the account to an attacker's device. A client-side Supabase call
  can't be gated, so the route performs the unenroll server-side (service-role
  admin API) behind the aal2 + `requireRecentMfa` gate; mobile MUST call it, not
  the Supabase client. Adding a new destructive
  action means adding a `requireRecentMfa` gate — do not regress this set. Like
  the timeout secret, an unset `STEP_UP_SECRET`/`SESSION_TIMEOUT_SECRET` makes
  the gate **no-op** (dev/test), so prod MUST set one.
- **Logout is server-side — and scoped to THIS session only (2026-07-01).**
  `POST /api/auth/sign-out` calls `supabase.auth.signOut({ scope: "local" })`:
  the current session's refresh token is revoked server-side (not just the
  cookie cleared), and the web broadcasts on `BroadcastChannel('mic-auth')` so
  other open tabs unmount sensitive UI immediately. The mobile app's sign-out
  (`mobile/stores/auth.ts`) passes the same explicit `scope: "local"`
  (supabase-js DEFAULTS to `global`). Scope MUST NOT widen back to `global`:
  the route is fired by every web logout including the IdleWatcher's automatic
  120-min idle timeout, so global scope revoked every device's refresh tokens
  — a laptop tab idling out logged the phone out. On its next cold start the
  mobile app's token refresh got 400 `refresh_token_not_found`, auth-js
  dropped the persisted session, and the user landed back on the email screen
  (the Sentry `auth_session_dropped` events; root-caused 2026-07-01).
  **Tripwire false-positive (fixed 2026-07-06):** the mobile diagnostic hook
  (`mobile/lib/auth-diagnostics.ts`) that emits `auth_session_dropped` was
  itself flooding Sentry after the scope fix — auth-js's
  `_recoverAndRefresh` logs `'session is not valid'` even when storage held
  NO session (only `_removeSession()` is null-guarded, not the debug line),
  so every signed-out cold start fired a false event (~7.6k events, 95% with
  an empty `auth_drop_status`, which is what "regressed" the resolved issue).
  The hook now reports a validity-line drop only when the preceding
  `'session from storage'` debug line actually carried a blob, and tags that
  case `auth_drop_code: stored_blob_invalid` so it never aggregates with
  server-rejection drops. Real drops (`removing the session`, with the
  AuthError code/status) are unaffected.
- **All-devices sign-out is the explicit action, and it revokes by JWT.**
  "Sign out everywhere else" (`revokeAllOtherSessionsAction` /
  `POST /api/sessions/revoke-others`) revokes the user's other Supabase
  sessions via `/logout?scope=others` keyed off the CALLER's token — the web
  action uses the cookie client's own `signOut({ scope: "others" })`; the REST
  route hands the raw Bearer token to `admin.auth.admin.signOut(jwt,
  "others")`. That admin call's first parameter is a JWT — passing a user id
  (the pre-2026-07-01 code) makes gotrue 401 and the revocation silently
  no-ops. There is NO gotrue admin revoke-by-user-id, so any "sign out user X"
  flow must hold a JWT for X — account deletion threads the caller's JWT into
  `scheduleDeletion` for its global revoke, and the deletion workflow's
  `revoke-sessions` step is an honest no-op (the final `deleteUser` destroys
  all sessions).
- **Refresh-token rotation is on.** Old tokens are invalidated after use.
- **Turnstile verification splits by surface (changed 2026-06-23).**
  Cloudflare Turnstile is the human-verification challenge everywhere, but
  WHO redeems the single-use token depends on the endpoint:
  - **Supabase auth flows** (sign-in magic link, signup link, signup
    password, password sign-in, accept-invite) forward the raw token via
    `options.captchaToken` and let **Supabase's native CAPTCHA** redeem it.
    These paths MUST NOT also call `verifyTurnstileToken` — a Turnstile token
    is single-use, so redeeming it app-side first would make every Supabase
    call fail. This closes the bypass where a bot could call the public
    Supabase auth endpoints directly (anon key is in the client bundle),
    skipping the Worker's app-side gate entirely.
  - **Our own non-Supabase routes** (`/coaches/apply`, `/api/coach/connect`)
    still verify **app-side** via `verifyTurnstileToken` — Supabase's CAPTCHA
    never sees those requests. A missing/misnamed `TURNSTILE_SECRET_KEY` makes
    that helper fail **closed** ("Verification is temporarily unavailable"),
    including on deployed dev. `schemas/env.ts` requires it in prod.
  - **Supabase native CAPTCHA must be ENABLED in the dashboard** (Auth →
    Bot/Abuse Protection → Turnstile + secret key) per project for the auth
    flows to be protected. **Rollout order is load-bearing:** deploy this code
    BEFORE flipping the dashboard toggle. New-code + CAPTCHA-off = KV-rate-limit
    only (degraded, still works); old-code + CAPTCHA-on = double-redeem (auth
    broken). Never flip the toggle ahead of the deploy. KV rate limits remain
    on every flow as defense-in-depth regardless.
  - **Mobile sends the token too (2026-06-23).** `mobile/components/auth/
    Turnstile.tsx` renders the Turnstile widget in a WebView and forwards the
    token to `signInWithOtp`/`signInWithPassword` (login) + the resend
    `signInWithOtp` (verify) via `options.captchaToken`; `verifyOtp` is not
    gated. Because `react-native-webview` is a native module, this needs a fresh
    native build to reach users — **do not flip the prod Supabase CAPTCHA toggle
    until that build ships**, or prod mobile auth breaks. Site key =
    `EXPO_PUBLIC_TURNSTILE_SITE_KEY` (unset on dev/local → skipped).
- **All `/app/*` is protected.** Unauthenticated requests redirect to login.
  `/coach/*` and `/admin/*` return **404** (not 403) to unauthorized callers so
  routes can't be enumerated.
- **The `/coach/*` admin-bypass and `/admin/*` both require FULL platform-admin
  status — role AND `ADMIN_EMAIL` (2026-07-01, AUTH-1/LIFE-4).** A bare
  `profiles.role === 'admin'` row is not sufficient for either surface; both
  now call `isPlatformAdmin(user, env)` (`lib/auth/require-admin.ts`), which
  requires the role AND the signed-in email to case-insensitively match
  `ADMIN_EMAIL`. `/admin/*` in `middleware.ts` fails **CLOSED** when
  `ADMIN_EMAIL` is unset (`isAdminEmail = adminEmail ? … : false`) — an
  unset/typo'd value locks the platform admin out rather than (as before)
  silently widening the gate to any `role='admin'` row. `schemas/env.ts` now
  hard-requires `ADMIN_EMAIL` in production for exactly this reason (see
  CLAUDE.md). The `/coach/*` admin-bypass (`lib/coach/access.ts`) uses the same
  `isPlatformAdmin` check, closing the prior gap where an account with
  `role='admin'` but a non-matching email could read any client's financials
  via `/coach/clients/[id]`.

## Data model

- **First-touch provisioning (`ensureUserBootstrap`, `lib/auth/bootstrap.ts`).**
  A `profiles` row is the parent every other table FKs to (`active_sessions`,
  `subscriptions`, categories, …); D1 has no Supabase-style insert trigger, so
  it's created explicitly on first authenticated touch. **Both transports MUST
  run it:** web from `completePostAuth` (every login), mobile from
  `GET /api/mobile/boot` (every boot — mobile auths client-side and never hits
  the web callback). It is idempotent (`INSERT OR IGNORE` on the profile row)
  and **must run BEFORE `recordSignIn`** — `active_sessions` FKs to
  `profiles(id)`, so a mobile-first signup with no profile row otherwise fails
  the session insert with `FOREIGN KEY constraint failed` and lands on the
  subscription wall (the 2026-06-17 mobile-signup incident). **The 14-day
  card-free local trial row is created here too** (`ensureSubscription`,
  restored 2026-07-07): plan `free_trial`, no billing refs; Paddle Prices
  carry no trial, so the first checkout charges immediately and its webhook
  overwrites the row (single writer of paid state). `trial_started` fires on
  creation. Default category/rule seeding is
  web-only-every-login (the `dismissed_default_rules` tombstone re-seed);
  mobile seeds once on profile creation (`seedDefaultsOnCreate`). A user stuck
  pre-fix self-heals on their next app open.
- **Supabase Auth** — users, magic-link sessions, refresh tokens (external).
- `mic-activity` cookie — HMAC-signed `<issued>.<last_active>.<sig>`; the only
  state driving idle/absolute expiry.
- `active_sessions` (migration 0008) — server-side session tracking for
  revocation on logout / account deletion. Recorded via `recordSignIn`: the web
  does it at the magic-link callback; the native app auths client-side (no
  callback), so it's mirrored from `GET /api/mobile/boot` instead (idempotent
  upsert by sid; device label from the `X-Compound-Client` header → e.g.
  "Compound app on iOS"). So native devices appear in, and can be revoked from,
  Settings → Active Sessions.
- **`profiles.last_active_at`** (drives coach roster / admin "last active") is
  stamped by `refreshSessionActivity` (`lib/sessions.ts`). Web stamps it from
  middleware on every authenticated request (sid present). The native/mobile
  Bearer path is excluded from the middleware matcher, so it stamps from
  `GET /api/mobile/boot` instead (per-launch, throttled 60s/user). The helper
  always updates `profiles.last_active_at` regardless of sid; the
  `active_sessions` row update is gated on the sid (native sessions aren't
  mirrored in `active_sessions`, so that part is a no-op for them).
- `mfa_recovery_codes` (migration 0007) — hashed TOTP recovery codes.
- KV `profile:<userId>` (300s TTL, `lib/subscription.ts`) — cached profile row the
  middleware reads each request. Cached columns: `role`,
  `onboarding_completed_at`, `deletion_scheduled_at`, `full_name`,
  `preferred_timezone`, `avatar_r2_key`, `household_id`.

## Flows

### Sign-in (magic link)
1. User submits email at `/login` (Turnstile token attached).
2. The action forwards the token to `signInWithOtp({ options: { captchaToken } })`;
   **Supabase's native CAPTCHA** redeems it (the token is single-use — not
   verified app-side; see Invariants). KV rate limits run first.
3. Supabase sends the magic link. Rate limit: 5 per email per 15 min; auth
   endpoints 10 per IP per 15 min (Cloudflare-level).
4. Link click → `/auth/callback` → session established.
5. New user → `/app/onboarding`; returning user → `/app/dashboard`. The wizard
   is 3 steps (Welcome+terms, Profile, Accounts) and hands off directly into
   budget-method setup from the Accounts step (`completeOnboarding`'s
   method-aware redirect — one continuous flow, see
   [budget-methods.md](budget-methods.md) §Flows). It emits the
   activation-funnel analytics events (`onboarding_started`,
   `onboarding_step_completed`, `onboarding_skipped`, `onboarding_completed`);
   `magic_link_sent` / `login_completed` / `logout` fire on the corresponding
   auth paths. Event→call-site map: docs/product-analytics.md.

   **Completion ordering (web vs mobile) — `onboarding_completed_at` must never
   lag `budget_setup.completed_at`.** Web stamps `onboarding_completed_at` at
   the **Accounts step** (`completeOnboarding`), BEFORE budget-method setup, so
   the picker → method flow → `/app` path is never gated. Mobile's flow is
   inverted (separate routes: welcome → connect-bank → method picker → method
   flow → celebration screen), so each budget-method `complete` route
   (`/api/onboarding/<method>/complete`) ALSO finishes account onboarding via
   the shared `markOnboardingComplete` ([lib/onboarding/complete.ts](../lib/onboarding/complete.ts))
   — idempotent, and a no-op on web (already complete). Mobile records the
   welcome-step Terms acceptance at **method selection** (`POST
   /api/onboarding/method` `acceptedTerms`) so that helper's terms-gate passes;
   the celebration screen's `POST /api/onboarding/complete` is then an
   idempotent no-op. This closed the 2026-06-17 trap where a user (a coach)
   finished budget setup but never tapped the celebration button, leaving
   `budget_setup.completed_at` set + `onboarding_completed_at` null — re-entry
   bounced the method picker (`setupComplete → /(app)`) against the onboarding
   gate forever. The mobile `(app)` gate also exempts coaches from the consumer
   wizard (mirror of the middleware coach bypass), and the picker routes a
   not-yet-onboarded user to `/onboarding/complete` rather than `/(app)`.
6. If an invite cookie is present, `/auth/callback` consumes it and redeems the
   coach/household invitation (see [coach-platform.md](coach-platform.md)).
   Household invitations expire 7 days after send; invites entering their last
   48h get ONE reminder email to the invitee from the daily cron
   (`remindExpiringHouseholdInvites`, src/workers/cron/daily.ts — growth
   WS-7). Because the DB stores only the token's sha256 hash, the reminder
   ROTATES the token and carries a fresh link that supersedes the original
   email's (same expiry; `reminder_sent_at`, migration 0118, dedupes; fires
   `household.invite_reminder_sent`).

### Sign-in (password — optional, 2026-06-12)
1. Magic link remains the DEFAULT; a password is an optional second door a
   user sets at signup or in Settings → Security (`setPasswordAction`,
   step-up gated, audit `auth.password_set`; mobile sets it via
   `supabase.auth.updateUser` on its Security screen). New passwords must
   meet the shared policy (see Invariants) and the UI shows the live
   requirements checklist.
   - **Signup with a password:** `/signup` has the same link/password toggle
     as `/login`. `signupWithPassword` (sign-in actions) calls
     `supabase.auth.signUp` — Supabase still sends a CONFIRMATION email
     through `/auth/confirm`, so both signup modes end on "check your
     inbox". Same `signup:*` rate-limit buckets; the Turnstile token is
     forwarded to Supabase's native CAPTCHA (see Invariants), and an
     already-registered email returns the same
     success-shaped response (anti-enumeration). Signup is a web-only
     surface (mobile has no account-creation screen).
   - **Signup attribution (2026-07-07, growth WS-1):** first-touch marketing
     attribution is stamped ONCE per account into `signup_attribution`
     (compound-core, migration 0117) by `completePostAuth` — only when
     `ensureUserBootstrap` reports first profile creation, never updated
     afterwards. Two sources, both cookies: `mic_attrib`, written CLIENT-side
     by `AttributionCapture` (marketing + auth layouts — client-side because
     marketing HTML is edge-cached, so middleware must not set per-visitor
     cookies there; captures utm_source/medium/campaign, gclid/msclkid/
     fbclid/ttclid inference, external referrer HOST, landing path;
     "first NON-direct touch" — a signal-less direct visit sets nothing).
     The `mic_attrib` write is CONSENT-GATED (2026-07-07): the first touch is
     computed immediately but parked in sessionStorage (`mic_attrib_pending`)
     until the cookie banner's Accept (localStorage `mic-cookie-consent`,
     shared via `lib/cookie-consent.ts`; the banner also renders on the auth
     layout so direct-to-/signup ad landings have a consent path) — no
     accept, no cookie. And
     the HttpOnly `mic_signup_hdyhau` (optional "how did you hear about us"
     select on /signup; the signup actions accept only `HDYHAU_OPTIONS`
     values). The client-writable `mic_attrib` is UNTRUSTED input —
     `parseAttributionCookie` (lib/attribution.ts) re-sanitizes and
     length-caps every field; hostnames only, never full referrer URLs.
     Fires `signup_attributed` (no PII); both cookies are cleared once
     consumed; erasure rides the profiles ON DELETE CASCADE. Both cookies
     are disclosed on /cookies. Mobile: n/a (signup is web-only, and the
     mobile-first bootstrap path has no cookies — such accounts simply have
     no attribution row).
   - **Changing an existing password requires the CURRENT password.**
     Whether one exists is tracked in `user_metadata.has_password`, stamped
     by every set path (`setPasswordAction`, `signupWithPassword`, the
     mobile mutation). Verification uses a throwaway non-persisting
     supabase-js client (`signInWithPassword`) so the live session is never
     rotated — web verifies server-side (KV rate-limited, 5 attempts per
     window, `pwd_verify:user:<id>`); mobile verifies on-device via
     `verifyCurrentPassword` in `mobile/lib/supabase.ts`. First-time set
     (no flag) skips the check, then stamps the flag.
2. `/login` → "Use a password instead" → a NATIVE form POST to
   `/auth/password` (no Server Action — keeps password sign-in working even
   with broken hydration). The Turnstile token rides in the `cf-turnstile-response`
   hidden field and is forwarded to `signInWithPassword({ options: { captchaToken } })`
   for Supabase to redeem (see Invariants); KV rate limits (10/IP, 5/email per
   15 min, `pwd:*` keys) match the magic-link actions; failures hit
   `detectFailedLoginBurst`. A Supabase captcha rejection redirects with
   `captcha_failed` (not `invalid_credentials`).
3. On success the route runs the SAME `completePostAuth` bootstrap as
   `/auth/callback` + `/auth/confirm` (profile bootstrap, session mirror,
   invite redemption, MFA gate) — password sign-ins must never bypass it.
4. Failures redirect to `/login?error=<code>&mode=password` with stable
   codes in `AUTH_LINK_ERRORS`: `invalid_credentials` (same code for
   wrong-password AND unknown-email — anti-enumeration),
   `password_rate_limited`, `captcha_failed`.
5. **There is NO "forgot password" email flow by design** — recovery is
   "sign in with a magic link, then set a new password in settings". Don't
   add a reset-token flow without revisiting the phishing surface.
5b. **Supabase rate-limit copy is ours, never theirs (2026-08-04).** A
   throttled send is classified by `isSupabaseRateLimitError` (429, the
   `over_email_send_rate_limit` / `over_request_rate_limit` codes, or a
   "For security purposes…" message) and rendered via
   `authRateLimitMessage(parseRetryAfterSeconds(msg))` —
   [lib/auth/rate-limit.ts](../lib/auth/rate-limit.ts) +
   [lib/errors/messages.ts](../lib/errors/messages.ts). Returning
   `error.message` is a review defect: it puts Supabase's voice (or the bare
   "email rate limit exceeded", which states no remedy and reveals the cap is
   on our mail sending) in front of the user. The `retryAfterSec` field stays
   on the result for callers that want to drive a countdown; the message now
   carries the wait either way. Applies to all four send paths —
   signup magic link, signup-with-password, sign-in magic link, and invite
   accept. Guard: `__tests__/lib/auth/rate-limit.test.ts` +
   the server-action half of `__tests__/lib/errors/no-raw-error-copy.test.ts`.
6. Mobile mirrors with `supabase.auth.signInWithPassword` on the login
   screen (no Turnstile on mobile, per the captcha architecture).

### Per-request gate (middleware)
1. Read Supabase session; if none → redirect to login (or 404 for coach/admin).
2. Validate `mic-activity`: reject if past 12h absolute or 120min idle; otherwise
   slide `last_active` and re-sign.
3. Load `profile:<userId>` from KV (or DB on miss) for role + gate columns.
4. Run subscription/coach gating (`gateForApp`) for `/app/*` — see
   [subscriptions-and-billing.md](subscriptions-and-billing.md).
5. The `IdleWatcher` (client, mounted in every portal layout) shows a warning
   toast 1 minute before idle expiry and force-logs-out the tab on expiry.
   Its "Stay Signed In" button hits `GET /api/auth/ping`, which sits OUTSIDE
   the middleware matcher and therefore refreshes the `mic-activity` cookie
   ITSELF (2026-07-01): a valid cookie slides `last_active` (preserving
   `issued`); an expired/over-cap/tampered cookie returns 401 and IdleWatcher
   logs the tab out — the button can never revive a session past a hard cap
   (the middleware re-checks the JWT-anchored absolute cap on the next real
   navigation regardless).

### MFA (TOTP)
- Enroll at `/auth/mfa/enroll`; recovery codes at `/auth/mfa/recovery`; challenge
  at `/auth/mfa`. SMS MFA is explicitly out of scope — TOTP only.
- **Step-up flow (web/cookie).** Passing a TOTP challenge (or consuming a
  recovery code) calls `stampStepUp()`, setting the `mic-mfa-step` cookie. A
  destructive action calls `requireRecentMfa`; on a miss it returns
  `redirectTo` = `/auth/mfa?reason=stepup&next=<path>` and the caller redirects
  there. After the user re-verifies, the cookie is re-stamped and the original
  action proceeds. Server actions throw `redirect(...)`; route handlers return
  `NextResponse.redirect()`.
- **Recovery-code redemption fails SAFE (2026-07-08).**
  `redeemRecoveryCodeAction` ([app/(auth)/auth/mfa/recovery/actions.ts](../app/(auth)/auth/mfa/recovery/actions.ts))
  is the lost-device path: consume one code → delete EVERY TOTP factor via the
  service-role admin API (the lost device is presumed compromised) → retire the
  remaining codes + `stampStepUp`. If the admin factor-deletion THROWS (transient
  admin-API/network glitch) the factor is still enrolled, so the action BAILS
  before retiring the remaining codes — it keeps them, does NOT stamp step-up,
  and returns `ok:false`. Wiping the codes while the factor survives would strand
  the user enrolled-but-code-less (the middleware keeps pinning them at
  `/auth/mfa` with no way to verify AND no code left to redeem — a permanent
  lockout); the one code they just spent is gone, but their other codes survive
  for a retry once the glitch clears.
- **Step-up flow (bearer/mobile — added 2026-06-10).** Bearer clients can't
  carry the HttpOnly cookie, so the proof travels as the `x-mic-step-up`
  header instead:
  1. The app runs a TOTP `challengeAndVerify` through supabase-js, which
     rotates the session and stamps a fresh `totp` entry (unix-seconds
     timestamp) into the access token's `amr` claims.
  2. `POST /api/auth/step-up` verifies the NEW token via JWKS, requires
     `aal2` AND a `totp` amr entry ≤5 min old, then mints
     `<unix_ms>.<hmac(secret, ts + ":" + userId)>` — the same secret family
     as the cookie, but **user-bound** (a header travels with explicit code,
     not a browser jar). Stable codes: `mfa_not_enrolled` | `mfa_required` |
     `unavailable` (secret unset — the downstream gates are no-ops then too).
  3. `requireRecentMfa({ returnTo, userId })` accepts the header as an equal
     proof to the cookie when `userId` is passed; gated routes (account
     delete, `POST /api/account/export`, session revokes, recovery-code
     regenerate) all pass it.
  The mobile client keeps the proof in memory only (`lib/step-up-state.ts`),
  attaches it on every request while fresh, and clears it on sign-out.
  `verifyAccessTokenString` (lib/auth/jwt-fast.ts) surfaces `amr` for this.
- **Login-time MFA gate (web).** `completePostAuth` ([lib/auth/post-login.ts](../lib/auth/post-login.ts))
  + the middleware gate make TOTP **mandatory**: a signed-in user with no
  verified factor is sent to `/auth/mfa/enroll`; an enrolled-but-`aal1` session
  is sent to `/auth/mfa`; `aal2` proceeds. Disabled when
  `ENVIRONMENT === "development"`.
  - **Middleware enrollment source (2026-07-13).** For a fast-verified `aal1`
    session, the middleware resolves "has a verified TOTP factor" via the SAME
    KV-cached authoritative lookup as the REST gate
    (`isMfaEnrolled`, [lib/auth/mfa-enrollment-cache.ts](../lib/auth/mfa-enrollment-cache.ts)),
    fail-OPEN on error — **never** via the SDK's
    `getAuthenticatorAssuranceLevel()`, whose no-JWT branch reads
    `session.user.factors` off the session COOKIE. That cookie field is
    client-editable with cookie possession (stripping `factors` bypassed the
    web challenge — the same gap class the REST gate closed on `/api/*`), and
    its server-side user proxy logged the SDK's "insecure getSession()"
    warning on every aal1 request. On the slow path (fast verify missed →
    `getUser()` ran) enrollment comes free off the server-verified user's
    `factors`, and the current level is re-read from the refreshed access
    token's `aal` claim (`decodeAalClaim`, token string only). Consequence:
    every factor write MUST keep busting `invalidateMfaEnrollment` — the web
    gate now depends on that cache too, not just the bearer gate.
  - The remaining `getAuthenticatorAssuranceLevel()` call sites (post-login
    routing + the MFA enroll/verify/recovery flow) only route the caller's OWN
    next step, so cookie-derived factors are acceptable there; they call
    through `getAssuranceLevelQuiet` ([lib/auth/server.ts](../lib/auth/server.ts))
    to suppress the SDK warning per-client.
- **Per-account MFA-enroll exemption (2026-07-07).** A user whose Supabase
  `app_metadata` carries `mfa_exempt: true` skips ONLY the no-factor → enroll
  mandate, in any environment. `app_metadata` is writable solely via the
  service-role admin API (never by the user, unlike `user_metadata`), so the
  flag is operator-stamped — it exists for app-store-review/demo accounts,
  which cannot enroll TOTP. The exemption is NEVER a challenge bypass: an
  exempt account that HAS a verified factor is still held at `/auth/mfa` by
  both `completePostAuth` and the middleware gate, and the step-up gates on
  destructive actions are untouched (they fail closed with `mfa_not_enrolled`
  for a factorless exempt account). Mirrored on mobile in
  `deriveMfaState` ([mobile/stores/auth.ts](../mobile/stores/auth.ts)) — it
  suppresses `mfaEnrollRequired` only, never `mfaRequired`.
- **Login-time MFA gate (mobile — parity, 2026-06-18).** The mobile app mirrors
  the web mandate client-side. `stores/auth.ts` `deriveMfaState(session)`
  synchronously reads the JWT `aal` claim + `session.user.factors` (sync to
  avoid an `onAuthStateChange` deadlock) and exposes `mfaRequired` (enrolled,
  still `aal1` → owes a challenge) and `mfaEnrollRequired` (no factor → must
  enroll). The auth gates route accordingly: `(auth)/_layout` holds the session
  at `(auth)/mfa-enroll` or `(auth)/mfa`; `(app)/_layout` redirects there before
  any product data renders (closes the app-restart + password-login bypasses).
  Enforcement is **production-only** (`EXPO_PUBLIC_ENV === "production"`),
  matching web's dev bypass. Enrollment is same-device-first: `(auth)/mfa-enroll`
  deep-links the `otpauth://` URI into the user's authenticator (no QR to scan
  with the device in hand), offers a copyable setup key, and requires the user
  to acknowledge saved recovery codes before entering the app. The challenge
  screen is `(auth)/mfa`; both the magic-link (`verify.tsx`) and password
  (`login.tsx`) sign-in paths flow through the gate.
- **Server-side MFA gate on the REST/bearer surface (2026-07-08).** The web
  mandate is enforced by middleware (before any `/app` page) and the mobile
  mandate client-side (before any data screen) — but `/api/*` is excluded from
  middleware, and both clients' gates are pre-request UI checks, not server
  enforcement. So a first-factor-only (`aal1`) access token — mintable directly
  against the public Supabase anon key with a stolen password / phished magic
  link, never touching our clients — could read every `/api/*` resource despite
  the account having TOTP enrolled. `getApiUser` ([lib/auth/api-user.ts](../lib/auth/api-user.ts))
  now closes this: it applies the SAME rule as the web middleware — block when
  the caller HAS a verified factor but presents `aal1` — to every data route.
  - **Decision logic (mirrors `nextLevel === 'aal2' && currentLevel !== 'aal2'`).**
    `aal2` callers pass with zero extra work (the hot path — every compliant web +
    mobile session). A FACTORLESS `aal1` caller passes (legitimately aal1 — nothing
    to challenge), so `mfa_exempt` store-review accounts need no special-casing
    (they're factorless → pass). Only an ENROLLED `aal1` caller on a
    non-carve-out route is blocked.
  - **Enrollment signal.** The cookie path LOCAL-VERIFIES the `sb-*-auth-token`
    JWT first (2026-07-10 — the same `verifyAccessTokenString`/JWKS path as
    the bearer path and middleware, no Supabase network round trip), so on
    that fast path enrollment resolves via the SAME `isMfaEnrolled` KV cache
    the bearer path uses below (the JWT carries `aal`/`amr` but not the
    enrolled-factors list). It falls back to `supabase.auth.getUser()` only
    when local verification fails (missing/malformed cookie, expired/
    near-expiry token, bad signature, or a token refresh) — on that fallback
    path enrollment comes free off the `user.factors` the call already
    returns. Bearer path (the token carries `aal` but not
    enrollment) resolves via `isMfaEnrolled`
    ([lib/auth/mfa-enrollment-cache.ts](../lib/auth/mfa-enrollment-cache.ts)) —
    KV `mfa_enrolled:<userId>` (300s), lazy admin `listFactors` backfill on miss,
    busted on every factor write (enroll action, recovery redemption, REST +
    web unenroll). The lookup runs ONLY for `aal1` requests (rare/suspicious);
    `aal2` never pays it.
  - **On block, `getApiUser` returns `null`,** so every existing call site
    (`if (!user) return unauthorized()`) denies with its normal 401 — no
    per-route change. Mobile never reaches a data route at `aal1` (its
    `(app)/_layout` redirects to the challenge screen first), so no client change
    is needed for correct UX.
  - **Carve-outs** for routes that legitimately serve a pre-challenge `aal1`
    caller pass `getApiUser({ allowAal1: true })`. The allowlist is EMPTY today
    (every `/api/auth/mfa` route is itself `aal2`-gated) and frozen by
    [__tests__/security/api-mfa-gate.test.ts](../__tests__/security/api-mfa-gate.test.ts)
    so a data route can't silently exempt itself.
  - **Rollout via `MFA_API_ENFORCEMENT`** (`off` default | `log` | `enforce`).
    `off` = fully inert (no lookup, no log). `log` = Phase 0: compute the verdict
    and log `mfa_api_would_block`, but never deny — observe real `aal1` traffic
    first. `enforce` = Phase 1: deny. **Fail-open** everywhere: any lookup error
    returns the user (never deny because enrollment couldn't be determined —
    identity is already verified), matching the middleware sub/onboarding gates'
    transient-failure posture. Ship `log`, watch for a clean window with no
    legitimate would-blocks, then flip to `enforce`.

## Edge cases & rationale

- **Profile-cache invalidation is correctness-critical.** Any code path that
  writes a cached profile column MUST call
  `invalidateProfileCache(env.KV_CACHE, userId)`. Gate columns (`role`,
  `onboarding_completed_at`, `deletion_scheduled_at`) cannot tolerate the 5-min TTL;
  cosmetic columns should still bust. This is an active contract in CLAUDE.md.
- **Accept-invite Turnstile gap** was closed 2026-06-04 — the accept-invite path
  enforces the same Turnstile + KV controls as sign-in. As of 2026-06-23 its
  token is forwarded to Supabase's native CAPTCHA (see Invariants), not redeemed
  app-side. Mobile now sends a Turnstile token too via a WebView widget
  (`mobile/components/auth/Turnstile.tsx`) — needs a native build to ship.
- **MFA enroll must clean up unverified leftovers via `listFactors().all`.**
  auth-js's `listFactors().totp` is filtered to `status === "verified"` only;
  unverified factors from an abandoned enrollment live solely in `.all`. The
  enroll form (`MfaEnrollForm`) scans `.all` (filtered to `factor_type==="totp"`)
  and unenrolls the unverified ones before calling `enroll()`. Skipping this lets
  a leftover unverified factor collide with the default empty friendly name —
  `enroll()` throws `A factor with the friendly name "" for this user already
  exists`. (Fixed 2026-06-05.)
- **`dateStyle` + `timeZoneName` throws on Workers.** Combining `dateStyle`/
  `timeStyle` with `timeZoneName` in `toLocaleString` throws "Invalid option" on
  the Workers runtime; this caused a `/app/settings/coach` 500. Build date strings
  without that combination.
- **Dev auth quirk.** The Next 16.2.6 `isAbsoluteUrl` hydration error can detach
  client `onSubmit` handlers in dev; test auth in a production build
  (`npm run preview`). See CLAUDE.md "Known issues".
- **No client handler may strand the user on a stuck spinner.** This is a
  codebase-wide convention, established while hardening auth but applied to
  every interactive client form/handler that sets a loading flag then `await`s
  a server action / Supabase SDK call / `fetch`: the `await` MUST be inside a
  `try` that resets the loading flag (via `catch` or `finally`) and surfaces a
  retry message (inline error or `toast.error`). A call that *throws* (dropped
  connection, aborted RPC, Supabase/route 5xx) — vs. returning `{ error }` —
  would otherwise leave the control disabled on a spinner forever. For
  optimistic handlers, the `catch` also rolls back the optimistic state (and
  `router.refresh()`es so the server truth returns). Auth surfaces covered:
  `SignInForm`, `SignupForm`, `AcceptInviteForm`, `MfaVerifyForm`,
  `MfaEnrollForm`, `RecoveryForm`, plus auth-adjacent `coaches/apply`
  `ApplyForm`, `ReacceptForm`, `OnboardingWizard`, coach + admin `InviteForm`.
  The `MfaEnrollForm` `startEnroll` (12s watchdog + "Try again") and
  `ReportsList`/`DeleteAccountPanel` (`try/finally`) are the reference patterns.
- **Turnstile widgets must wire `onError`.** All six `<Turnstile>` usages set
  `onError` (not just `onSuccess`/`onExpire`). Without it, a failed-to-load /
  errored challenge leaves `captchaToken` null and the submit button
  permanently disabled with no message — a silent dead-end on a flaky network.
- **The post-auth bootstrap must not drop a valid session.** `completePostAuth`
  wraps the `getAuthenticatorAssuranceLevel()` call (and every profile-bootstrap
  step) so a thrown call defaults to the `/auth/mfa/enroll` redirect rather than
  rejecting the route — a rejected route would bounce a user with a freshly
  minted session back to `/login` ("clicked my link, got kicked out"). The
  middleware MFA gate re-checks AAL on the next request, so the worst case is
  one extra hop.
- **Middleware gates fail OPEN on a *thrown* profile lookup, except admin.**
  A D1 blip on the profile read sets `profileLookupFailed` (distinct from
  "profile is null"); the onboarding, coach, AND subscription gates skip rather
  than bounce a fully-onboarded user into onboarding, 404 a real coach, or wall a
  paying subscriber. The subscription case matters because `gateForApp(null)`
  DENIES with `no_subscription` — it does NOT treat null as allow — so the deny
  branch is guarded by `!profileLookupFailed` too (added consistent with the
  onboarding/coach gates); every redirect-style gate now carries that guard, and
  the `(app)`/`(coach)` layouts re-read role/subscription and fail closed as the
  backstop. The **admin** gate still fails closed — highest-privilege surface,
  the role+`ADMIN_EMAIL` invariant must hold even during a blip.

## Implemented by

- `middleware.ts` — session validation, gating, Turnstile (invokes the timeout
  helper at the "Idle session timeout + absolute session lifetime" block, ~L423)
- `lib/session-timeout.ts` — the `mic-activity` HMAC cookie (`COOKIE_NAME`),
  120-min idle + 12h absolute enforcement
- `lib/auth/` — `getUser()`, `api-user.ts` (`getApiUser` — Bearer-first, then
  cookie; bearer verified via lazily-imported `jwt-fast` / JWKS);
  `require-admin.ts` — `isPlatformAdmin` (role AND `ADMIN_EMAIL` match, fails
  closed on an unset email), the single check `/admin/*`, the `/coach/*`
  admin-bypass (`lib/coach/access.ts`), and `/api/admin/*` all share
- `lib/subscription.ts` — KV profile cache + `invalidateProfileCache`
- `lib/mfa/` — TOTP enroll/challenge/recovery
- `lib/mfa/step-up.ts` — `requireRecentMfa` / `stampStepUp` /
  `mintStepUpToken`, the `mic-mfa-step` cookie + `x-mic-step-up` bearer header
  (step-up gate). Callers: `app/api/account/delete/route.ts`,
  `app/api/account/export`, `app/api/sessions/*`, `app/api/auth/recovery-codes`,
  `app/api/auth/mfa/unenroll` (mobile MFA-removal mirror of
  `removeAuthenticatorAction`), `app/api/auth/step-up` (mint),
  `app/(app)/app/settings/{mfa,recovery-codes,sessions,data-export}-actions.ts`
- `app/(auth)/*` — login, signup, callback, MFA, accept-invite pages
- `lib/middleware/` — Turnstile verification helpers

## Tests

- `__tests__/` auth/session suites (jest)
- `e2e/` Playwright auth flows (run against a production build per the dev quirk)

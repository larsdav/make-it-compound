# Mobile Session 1 → 2/3 Handoff

Session 1 (2026-06-09) delivered the foundation: workspace + shared package,
design system, auth end-to-end, and placeholder screens at every route.
Sessions 2 and 3 build product screens on top — **import UI exclusively from
`components/ui`, types from `@compound/shared`, and call the API only through
`lib/api.ts`.**

> **Context for future sessions:** this is a greenfield rebuild. The previous
> mobile app (`apps/mobile/`, deleted 2026-06-09, recoverable from git history
> before commit `1bc4e8fa`'s working tree) is NOT the ancestor of this code,
> but its API audit produced `schemas/api/responses.ts` at the repo root —
> that file is still the live wire contract and the server still `satisfies`
> it. We re-export its types from `@compound/shared`.

---

## What exists after Session 1

- **Workspace layout (deliberately NOT npm workspaces):** `mobile/` has its
  own `node_modules` + lockfile (`cd mobile && npm install`), and depends on
  the shared package via `"@compound/shared": "file:../packages/shared"`.
  We tried npm workspaces first; hoisting put `nativewind` next to the web
  app's Tailwind **v4** and NativeWind hard-requires Tailwind **v3**
  ("NativeWind only supports Tailwind CSS v3" at Metro config load), and an
  npm `overrides` scope couldn't beat dedupe. Standalone install nests the
  right versions deterministically and leaves the web lockfile untouched.
  Metro still watches the repo root (`metro.config.cjs`) for the shared
  package's import of root `schemas/api/responses.ts`.
- **`packages/shared` (`@compound/shared`):** pure TS, consumed as source.
  - `types/` — re-exports the wire types from root `schemas/api/responses.ts`
    (single source of truth; zod erased via `import type`), plus hand-derived
    types for `/api/mobile/boot`, the coach directory, roles, subscription.
  - `schemas/` — client-side zod mirrors of server INPUT schemas (transaction
    list query/patch, budget PUT, coach message send, notification prefs).
    Each file names the server route it mirrors — keep in lockstep.
  - `utils/` — `formatCurrency`/`parseCurrency` (integer cents only),
    `formatDate`/`groupByDate`/`monthLabel`/`currentMonthKey` (local-date
    parsing — never `new Date("YYYY-MM-DD")`), `calcPercentUsed`/
    `getBudgetStatus` (75/100 thresholds). Tested via root jest
    (`npx jest packages/shared` — 20 tests).
- **Expo app (`mobile/`):** SDK 54, expo-router v6 (typed routes on),
  NativeWind v4 (Tailwind 3 config mirroring the web `@theme` brand tokens),
  Reanimated v4, React Query 5, Zustand 5.
- **Auth (fully working):** Welcome → Login (magic link) → Verify (deep link
  `compound://auth/verify`) → optional MFA (6-cell TOTP, paste support,
  5-failure 30s lockout). Session in `expo-secure-store`; auth gates in
  `(app)/_layout` and `(coach)/_layout`; coach gate decodes the JWT's
  top-level `role` claim (same claim `lib/middleware/auth.ts` checks).
- **Design system:** 16 components in `components/ui/` + `Screen`/`Header`/
  `TabBar`/`Placeholder` in `components/layout/`. TabBar hides itself when a
  tab's nested stack is past its index route.
- **Placeholders:** every route in the brief exists and renders
  "Built in Session N".

## Verification status (Session 1 exit)

- `tsc --noEmit`: 0 errors on both `packages/shared` and `mobile`.
- Root jest: 3 suites / 20 tests pass for shared utils (`npx jest packages/shared`).
- `expo export --platform ios` (full Metro bundle + Hermes bytecode): passes.
  Bundling is the canary for babel/NativeWind config drift — run it after
  any config or dependency change.
- Root web app: `tsconfig.json` excludes `mobile` + `packages`; eslint and
  jest configs ignore `mobile/**` (they ignored `apps/mobile` before).
  Root `package.json`/`package-lock.json` are byte-identical to before the
  rebuild — the web deploy pipeline is untouched.

---

## API endpoint inventory (verified against `app/api/` 2026-06-09)

Auth: every route resolves the caller via `lib/auth/api-user.ts` —
`Authorization: Bearer <supabase access token>` (verified by JWKS, ES256).
Errors: `{ error, code?, issues? }` from `lib/api-error.ts`; `code` slugs are
stable. **There is no `/api/auth/magic-link` route** — mobile requests magic
links client-side via `supabase.auth.signInWithOtp` (web sign-in is a Server
Action with Turnstile; Supabase-level captcha is OFF, which is why the direct
SDK call works).

Wrapped in `lib/api.ts` (all verified to exist):

| Area | Endpoints |
|---|---|
| Boot | GET `/api/mobile/boot` (launch snapshot: user/profile/subscription gate/unread), GET `/api/mobile/version` |
| Accounts | GET `/api/accounts`, PATCH `/api/accounts/[id]` |
| Plaid | POST `/api/plaid/link-token/create`, POST `/api/plaid/exchange`, POST `/api/plaid/items/[itemId]/disconnect`, POST `/api/plaid/refresh-balance` |
| Transactions | GET `/api/transactions` (cursor-paginated; q/from/to/account_id/category_id filters), PATCH `/api/transactions/[id]` (categoryId/notes/excludedFromRate) |
| Categories | GET `/api/categories` |
| Budget | GET `/api/budget?month=`, PUT `/api/budget` (bulk upsert `{items:[{categoryId,month,amountCents}]}`), POST `/api/budget/copy-last-month` |
| Goals | GET `/api/goals`, GET `/api/goals/[id]`, POST `/api/goals/[id]/contribute` |
| Debts | GET `/api/debts`, GET `/api/debts/[id]`, POST `/api/debts/[id]/pay` |
| Insights | GET `/api/insights/recurring`, GET `/api/wealth-building` |
| Reports | GET `/api/reports/monthly`, GET `/api/reports/monthly/[month]` (+ `/pdf`) |
| Notifications | GET `/api/notifications`, PATCH `/api/notifications/[id]`, GET+PATCH `/api/notifications/preferences` (PATCH is `.strict()` — no unknown keys) |
| Push | POST `/api/devices/register`, POST `/api/devices/unregister` (FCM/APNs native tokens) |
| Household | GET `/api/household` |
| Coach (client side) | GET `/api/coaches/directory` (subscriber-gated), GET+POST `/api/coach/messages`, POST `/api/coach/connect`, POST `/api/coach/disconnect` |
| Coach (coach side) | GET+POST `/api/coach/clients/[clientId]/messages`, GET `/api/coach/clients/[clientId]/session-brief`, `/snapshot-pdf`, `/compliance-export` |

Also available but unwrapped (add to `lib/api.ts` as screens need them):
`/api/transactions/export(-pdf)`, `/api/transaction-links`, `/api/budget/cover`,
`/api/budget/[id]` (DELETE), `/api/goals/[goalId]/roundup`, `/api/net-worth/*`,
`/api/health-score/*`, `/api/milestones`, `/api/wins/latest`, `/api/insights/latest`,
`/api/search`, `/api/ask`, `/api/profile`, `/api/profile/avatar`,
`/api/household/invite`, `/api/household/members`, `/api/invites/redeem`,
`/api/stripe/checkout`, `/api/stripe/portal`, `/api/billing/annual-upsell`,
`/api/onboarding/complete`, `/api/onboarding/sync-status`, `/api/onboarding/first-insight`,
`/api/account/delete`, `/api/account/export`, `/api/pay-schedule`, `/api/tax-summary`.

## Missing endpoints (Sessions 2/3 backend work)

The web renders these via Server Components / Server Actions — no REST mirror
exists yet:

1. **Coach client list + detail** — `GET /api/coach/clients`,
   `GET /api/coach/clients/[clientId]` (web: `app/(coach)/coach/clients/`).
   Needed for the coach tab. Gate with the same coach-role check the
   middleware uses.
2. **Coach session notes CRUD** — no `/api/coach/clients/[clientId]/notes`
   routes (only messages/session-brief exist). Needed for the notes screen.
3. **Dashboard aggregate** — there is no single `GET /api/dashboard`. Either
   compose from existing endpoints (accounts + transactions + budget +
   wealth-building) or add a mobile-shaped aggregate next to
   `/api/mobile/boot`. Mind the KV dashboard-agg cache contract
   (`lib/dashboard-agg-cache.ts`) if adding one.
4. **CSV export returning JSON** — `/api/transactions/export` streams a file;
   decide share-sheet handling (expo-sharing) rather than a `{csv}` JSON body.

When adding any of these: shapes go in root `schemas/api/responses.ts`
(server `satisfies`, shared re-exports `import type`), errors via `apiError()`,
copy from `lib/errors/messages.ts`, `track()` at the shared seam.

## Architecture decisions (binding for Sessions 2/3)

- **Cents everywhere.** All money is integer cents end-to-end;
  `CurrencyInput`/`CurrencyDisplay`/utils all speak cents. Never floats.
- **Single API path.** Screens never call `fetch` — extend `lib/api.ts`,
  and add query keys to `constants/queryKeys.ts` (keys mirror resources;
  invalidate by prefix).
- **Types are re-exports, not copies.** If a response shape changes, change
  root `schemas/api/responses.ts` in the same commit as the route (existing
  repo rule) — shared/mobile pick it up automatically.
- **NativeWind for styling**; raw `style` objects only where classes can't
  express it (animations, dynamic colors). Brand tokens in
  `tailwind.config.js` + `constants/colors.ts` mirror `app/globals.css` —
  change all three together.
- **`Screen` wraps every screen**; placeholders are replaced in place
  (file paths/route names are final).
- **Toast for user-facing errors** — human copy, never `ApiError.message`
  passthrough for 5xx (`code` slugs may drive branching). 401s are not
  Sentry-reported (routine expiry); everything else non-OK is.
- **Boot flow:** after sign-in, `useCurrentUser()` (GET `/api/mobile/boot`)
  provides profile/subscription `gate` — Session 2's dashboard must honor
  `gate !== "allow"` with a paywall screen before rendering data.
- **Onboarding redirect** (boot's `profile.onboardingCompletedAt === null` →
  `/onboarding/welcome`) is NOT wired yet — Session 2, in `(app)/_layout`.

## Issues hit + resolutions

- **`babel-preset-expo` must be an explicit devDependency, PINNED to the SDK
  line (`~54.0.11`).** It doesn't hoist out of `expo`'s tree, and installing
  `latest` (v56) silently DROPS the class-private-fields transform — Metro
  bundles fine, then `hermesc` fails with "private properties are not
  supported" on react-native's own `DOMRectReadOnly`. After changing babel
  config/deps, bundle with `--clear` (stale transform cache reproduces the
  old error).
- **`metro.config.cjs`, not `.js`.** Metro's loader falls back to dynamic
  `import(rawWindowsPath)` when `require` of the config throws, which dies
  with `ERR_UNSUPPORTED_ESM_URL_SCHEME` and MASKS the real error. Debug with
  `node -e "require('./metro.config.cjs')"` to see the true failure.
- **PowerShell `>` corrupts binary git output** — `git cat-file blob … > f`
  re-encodes UTF-16 and doubles PNGs. Use `cmd /c "git cat-file … > f"`.
  (Assets in `mobile/assets/` were recovered byte-identical from git history.)
- **Reanimated v4 babel:** do NOT add `react-native-reanimated/plugin` —
  `babel-preset-expo` SDK 54 wires the worklets plugin; doubling it breaks
  the build. NativeWind needs `jsxImportSource: "nativewind"` on the preset.
- **NativeWind v4 uses Tailwind 3** — the mobile `tailwind.config.js` is
  Tailwind-3 syntax even though the web app is on Tailwind 4 CSS config.
- **No "Use Face ID instead" on the MFA screen** (brief deviation): a local
  biometric cannot satisfy a Supabase server-side TOTP challenge (aal2).
  Face ID belongs in an app-lock layer (Session 3, `hooks/useBiometrics.ts`
  is ready for it).
- **`q()` helper** takes `object` — TS interfaces lack index signatures, so a
  `Record<string,…>` parameter rejects typed param objects.
- **Coach-role gating** decodes the access token's top-level `role` claim
  (the server's custom claim), not `app_metadata` — display-only; the server
  re-verifies every request.

## Pre-device-testing checklist (not yet done)

- Create `mobile/.env` from `.env.example` (dev Supabase project values).
- Supabase dashboard: add `compound://auth/verify` to the auth redirect
  allowlist or magic links will 400.
- Configure Sentry org/project for `@sentry/react-native/expo` plugin
  (build-time warning otherwise; runtime is fine).
- `device_tokens` migration + `FCM_SERVICE_ACCOUNT_JSON` are prerequisites
  for push (Session 3).

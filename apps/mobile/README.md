# Compound — Mobile App (iOS + Android)

Production-ready Expo / React Native client that talks to the same
Cloudflare Workers API the web app uses. Auth is Supabase magic-link
OTP; every `/api/*` request rides the existing bearer path
(`lib/auth/api-user.ts` on the server).

## Screens included

| Tab | Screens |
|---|---|
| **Home** | Dashboard (greeting, net worth, wealth-building rollup, top goal, recent activity, plan) |
| **Activity** | Transactions list (search + filter sheet + bulk select + infinite scroll) → tx detail (categorize sheet, notes, delete) |
| **Budget** | Per-category month view, inline-edit sheet, copy-last-month |
| **Goals** | List → goal detail (contribute sheet, progress, delete) → new-goal form |
| **More** | Accounts (list/detail/new/edit), Debts (list/detail/new), Subscriptions (recurring with price-hike/unused flags), Insights (AI weekly + top merchants + month-over-month shifts), Taxes (deductibles by tax line + estimated savings), Notifications (list with mark-read/dismiss), Settings hub |

**Settings sub-screens:** Profile · Notification preferences · Security & lock (biometric) · Household (invite/remove) · Categories editor (create / edit name+type / wealth-building flow-role for transfers / archive)

**System / utility screens:** Sign-in (email) · Verify OTP · Update required · Onboarding (3-step welcome → profile → connect-a-bank) · Connect a bank (Plaid Link) · Billing (Stripe Checkout via web-browser; Customer Portal for paid users) · Notifications screen

## What's wired

- **Auth:** Supabase JS SDK with `expo-secure-store` for the refresh token + `AsyncStorage` for the access token. Magic-link OTP flow (no passwords).
- **Data:** React Query end-to-end. Every screen uses `useQuery` / `useMutation` from `@tanstack/react-query`. Mutations invalidate the right query-key slice automatically.
- **Realtime:** WebSocket to `consumer.makeitcompound.com`'s `NotificationHub`. Server-side `pushInvalidate` events fan into React Query cache invalidations.
- **Push:** `expo-notifications` registers FCM/APNs tokens via `/api/devices/register` on cold start; the server's `lib/notifications.ts` fans them out via FCM HTTP v1 (unconditional — no feature flag; no-ops for users with no registered device tokens).
- **Plaid Link:** `react-native-plaid-link-sdk` (dev-client only — not Expo Go). `/api/plaid/link-token/create` + `/api/plaid/exchange` already exist.
- **Stripe Checkout:** `expo-web-browser` `openAuthSessionAsync`. Customer Portal for paid users. Designed for the App Store "Reader app" exemption: no in-app pricing.
- **Biometric lock:** `expo-local-authentication` (Face ID / Touch ID / fingerprint / passcode fallback). Toggle in Settings → Security.
- **Error tracking:** `@sentry/react-native` (no-op in dev builds without DSN).
- **Toasts + haptics:** Global `toast.success/error/info`; subtle haptics on mutations.
- **Skeleton loaders + empty states** on every list — mobile-best-practice loading affordance.

## First run

```bash
cd apps/mobile
npm install                              # use --legacy-peer-deps if needed
# Edit app.json `extra` to set supabaseUrl + supabaseAnonKey
npx expo start                           # press `i` (iOS sim) or `a` (Android)
```

> Plaid Link + push notifications need a **development build**, not Expo Go.
> `npx expo prebuild && npx expo run:ios` (or `run:android`) builds one.

## Tests

```bash
cd apps/mobile
npm test
```

Covers pure utils (currency / date / version compare), API client (bearer
injection, error normalisation), endpoint helpers, push registration
flow, AppLock, and key components (Button, ListRow, ProgressBar,
EmptyState, Skeleton, Toast, CategorySheet).

E2E + visual regression lives separately via Maestro — see `maestro/README.md`.

## Real screenshots (CI)

Every PR that touches `apps/mobile/` runs the Maestro suite on a real
iOS simulator and uploads the resulting PNGs as workflow artifacts. See
`.github/workflows/mobile-screenshots.yml`.

Required GitHub Actions secrets:
- `EXPO_TOKEN` — for EAS Build (local profile)
- `SUPABASE_URL` + `SUPABASE_ANON_KEY` — non-prod demo project
- `MAESTRO_BEARER` — long-lived Supabase JWT for the demo user

To run locally:
```bash
cd apps/mobile/maestro
maestro test flows/
# screenshots → apps/mobile/maestro/screenshots/
```

## Production build + submit

```bash
npx eas build --profile production --platform ios
npx eas build --profile production --platform android
npx eas submit --profile production --platform ios
npx eas submit --profile production --platform android
```

OTA JS-only updates: `npx eas update --branch production`.

## Pre-launch checklist

**Server-side (main repo):**
- [ ] Migration `0018_device_tokens.sql` applied to prod + dev D1s (the
      `0019_mobile_push_feature_flag.sql` flag was removed — push is unconditional)
- [ ] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker
- [ ] Bundle ID filled in `public/.well-known/apple-app-site-association` (Apple Team ID)
- [ ] SHA-256 filled in `public/.well-known/assetlinks.json` (Play upload key fingerprint)
- [ ] KV `mobile:version:ios` + `mobile:version:android` populated
- [ ] Test push confirmed landing on a real device (push is unconditional — no flag)

**Mobile-side (here):**
- [ ] `supabaseUrl` + `supabaseAnonKey` set in `app.json` `extra` (or via app.config.ts + env)
- [ ] Apple Developer Program enrolled, App Store Connect record created
- [ ] Play Console app published to internal testing
- [ ] Privacy nutrition labels (App Store) + Data Safety form (Play) filled in
- [ ] Plaid iOS bundle ID + Android package added to Plaid Dashboard's allow-list
- [ ] Stripe webhook redirect URLs include `compound://` for deep-link return

## What's still NOT in v1 (deferred)

- Coach surface (`/coach/*`) — separate workstream
- AI insight chat (read-only weekly headline + stats only for v1)
- Widgets / Apple Watch glance / Siri Shortcuts
- PDF export (server-side route TBD; client uses email-export for now)
- Offline read cache (React Query persists in memory only)
- In-app screenshot / share for budget snapshots
- **Pay-period overlay** (Spec 3, Tier A) — the `/api/pay-schedule` GET/PUT/DELETE
  contract + `payScheduleResponseSchema` are live; the pure `lib/budget/pay-periods`
  engine is portable. **Deferred:** the mobile budget-screen "this paycheck" card +
  cadence editor.
- **Monthly snapshot share card** — web shows a "Share snapshot" action on each
  expanded monthly report: a branded card (savings rate / saved / safe-to-spend /
  win) plus a one-tap Share via the Web Share API, with the caption built by the
  portable pure helper `buildShareSummary` in `lib/reports/share-summary.ts`.
  **Deferred:** the mobile equivalent — render the same card on the reports
  screen and wire React Native's `Share.share({ message: buildShareSummary(...) })`.
  No new endpoint (`safeToSpendCents` is already on the shared monthly-report
  response shape).
- **Subscription creep trend** — web shows a "your recurring costs are up $X/mo
  (+Y%) vs 3 months ago" banner on the subscriptions page, computed by the pure
  `computeSubscriptionCreep` in `lib/subscriptions/creep.ts` from the 6-month
  transaction window the page already scans. **Deferred:** to mirror on mobile,
  expose the creep summary on `GET /api/insights/recurring` (re-derive the
  baseline-month per-merchant amount there and run the same pure helper), add it
  to `recurringResponseSchema`, and render a banner on the mobile Subscriptions
  screen. No new client math beyond the shared helper.
- **Debt payoff projection + extra-payment simulator** — web shows a per-debt
  payoff date / total interest and a live "what if I paid $X extra" recompute on
  the goals/debts page. The math is the portable pure function `calcDebtPayoff`
  in `lib/debts.ts` (single source of truth; web imports it directly). The mobile
  debts list currently shows balance / APR / min payment only. **Deferred:** the
  mobile debt-detail (`debts/[id]`) projection block + an extra-payment input that
  recomputes via a port of `calcDebtPayoff` (no new endpoint needed — it's pure
  client math over the debt fields already returned by `GET /api/debts`).
- **Ready-to-Assign "still due this month" line** (recurring bills + planned
  expenses) — web-only display change on the budget screen; mirror the
  informational line on the mobile budget screen (data is already available via
  the same recurring/planned endpoints).
- **Budget-threshold alerts — native push already works** (server-side `notify()`
  fans out FCM via the existing token path, so the alert reaches the device with
  no app change). **Deferred:** two settings-screen controls
  (`inappBudgetAlertsEnabled` toggle + `budgetAlertThresholdPct` select — already
  live on the `/api/notifications/preferences` PATCH contract) and routing the
  `/app/budget?cover=<id>` deep-link to the mobile budget screen with the cover
  sheet pre-opened.
- **Remove a single account from a Plaid connection** — the full REST surface is
  live and mirrored in `src/api/endpoints.ts`: `createPlaidLinkToken({ mode:
  "manage", itemId })` opens Plaid's Account Select in update mode, and
  `reconcilePlaidAccounts(itemId)` detaches the removed accounts (→ frozen manual
  accounts) and returns them with transaction counts. **Deferred:** the mobile UI
  — a "Manage accounts" affordance that launches Account Select via
  `react-native-plaid-link-sdk` update mode, then shows the keep-vs-delete-
  transactions prompt (delete = `deleteAccount(id)`, which now clears the ledger
  rows too). Web parity: `components/plaid/PlaidLinkButton.tsx` (`mode="manage"`)
  + `app/(app)/app/accounts/AccountsManager.tsx`.
- **Whole-bank Disconnect + delete-transactions prompt** — web-only today
  (mobile has no Disconnect/account-management screen yet, only marketing copy in
  `connect.tsx`). The web `POST /api/plaid/items/[itemId]/disconnect` response now
  includes `accounts: [{ id, name, mask, transactionCount }]` so the client can
  offer "also delete the transaction history?" (delete = `deleteAccount(id)` per
  account). **Deferred:** the mobile Accounts → bank-details Disconnect UI +
  this prompt.

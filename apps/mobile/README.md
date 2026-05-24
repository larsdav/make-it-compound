# Compound — Mobile App (iOS + Android)

Expo / React Native client that talks to the same Cloudflare Workers API
the web app uses. Authentication is Supabase magic-link OTP; every
`/api/*` request rides the existing bearer-token path
(`lib/auth/api-user.ts`).

## What's here

```
apps/mobile/
├── app/                       expo-router file-based routes
│   ├── _layout.tsx            root + AuthProvider + RouteGuard
│   ├── index.tsx              "/" → bounces to (auth) or (app)
│   ├── (auth)/                magic-link OTP sign-in stack
│   │   ├── sign-in.tsx
│   │   └── verify.tsx
│   ├── (app)/                 authenticated tab navigation
│   │   ├── _layout.tsx        boot + version gate + push registration
│   │   ├── index.tsx          dashboard (uses /api/mobile/boot)
│   │   ├── accounts.tsx       reads /api/accounts
│   │   ├── transactions.tsx   reads /api/transactions (cursor paginated)
│   │   └── settings.tsx       identity + sign-out + web links
│   └── update-required.tsx    forced-upgrade landing
├── src/
│   ├── api/
│   │   ├── client.ts          fetch wrapper that injects the bearer
│   │   ├── endpoints.ts       typed wrappers per route
│   │   └── types.ts           response shapes
│   ├── auth/
│   │   ├── supabase.ts        SDK + SecureStore refresh-token adapter
│   │   └── AuthContext.tsx    useAuth() hook
│   ├── push/
│   │   └── registration.ts    FCM/APNs token → /api/devices/register
│   ├── theme/
│   │   ├── colors.ts          brand palette (mirrors web tailwind)
│   │   └── typography.ts
│   ├── components/            Button, Card, ScreenContainer, ErrorView
│   └── util/                  formatCurrency, compareVersion
└── __tests__/                 jest-expo + @testing-library/react-native
```

## First run

```bash
cd apps/mobile
npm install                    # or pnpm install
# Fill in supabaseUrl + supabaseAnonKey under "extra" in app.json,
# OR rename to app.config.ts and read from process.env.
npx expo start
```

Then press `i` for the iOS simulator (Xcode required) or `a` for an
Android emulator. Or scan the QR with Expo Go on a real device for the
quickest smoke test.

> **Expo Go limitation:** real push notifications won't fire in Expo
> Go — you'll need a development build (`npx expo prebuild && npx
> expo run:ios`) once you start testing the FCM pipeline end-to-end.

## Build for the stores

EAS Build is preconfigured in `eas.json`:

```bash
npx eas login
npx eas build --profile production --platform ios
npx eas build --profile production --platform android
npx eas submit --profile production --platform ios
npx eas submit --profile production --platform android
```

OTA bundle updates: `npx eas update --branch production`.

## Tests

```bash
npm test
```

Tests use `jest-expo` + `@testing-library/react-native`. We focus on
pure-function tests (formatters, version compare) and component-level
behavior tests; full E2E lives separately via Detox / EAS-driven device
testing.

## What's NOT here yet (intentionally)

- Plaid Link bank-connection screen (needs `react-native-plaid-link-sdk`
  + iOS Universal Links wired to Plaid's redirect)
- Stripe Checkout in-app browser flow (existing web checkout opens via
  `expo-web-browser` until we add the iOS Reader-app exemption form to
  App Store Connect)
- Categorise-a-transaction modal (waiting on category-picker design)
- Goals, budgets, debts, recurring detection screens
- Coach app surface (`/coach/*` — deferred per the audit plan)
- Biometric app lock (`expo-local-authentication`)
- Widgets, Apple Watch glance, Siri Shortcuts (v3 polish)

## Pre-launch checklist (server-side)

These all live in the main repo, not here, but they need to be done
before the app can be released to the stores:

- [ ] Apply migrations `0018_device_tokens.sql` + `0019_mobile_push_feature_flag.sql`
- [ ] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker
- [ ] Replace `[PLACEHOLDER:TEAMID]` in `public/.well-known/apple-app-site-association`
- [ ] Replace `[PLACEHOLDER: SHA-256 ...]` in `public/.well-known/assetlinks.json`
- [ ] Set KV `mobile:version:ios` + `mobile:version:android` with real values
- [ ] Flip the `mobile_push_enabled` feature flag once an FCM test push works

# Mobile Testing Strategy

## Unit Tests (Vitest)

- **Location:** `mobile/__tests__/`
- **Run:** `cd mobile && npx vitest run` (or `npm test`)
- **Config:** `mobile/vitest.config.ts` — node environment; native modules
  (`react-native`, `expo-*`, `@sentry/react-native`, `lib/supabase`) are
  `vi.mock`'d per test file, never loaded.

Coverage (46 tests at Session-3 exit; 137 tests across 20 files as of the
2026-07-01 gap pass + discussion-points/bulk-dismiss work):

- `__tests__/utils/*` — shared currency/budget/date utils (integer-cents
  API: `formatCurrency(123456) → "$1,234.56"`; budget status values are
  `under | warning | over`).
- `__tests__/constants/noteTemplates.test.ts` — session-note type derivation
  from the leading markdown heading (the server has no `type` column).
- `__tests__/stores/auth.test.ts` — auth store transitions + coach-role
  derivation from the JWT `role` claim.
- `__tests__/lib/api.test.ts` — ApiError shape, `{ error, code }` error
  contract, 204 handling, Sentry's 401 exemption, bearer header.
- `__tests__/lib/push.test.ts` — push deep-link routing table. (The brief's
  `isQuietHours` doesn't exist client-side — quiet hours are enforced
  SERVER-side in `lib/notifications/push.ts`, so the routing table is the
  testable client logic.)
- `__tests__/components/bottomSheetGeometry.test.ts` — `BottomSheet` snap math
  (`components/ui/bottomSheetGeometry.ts`): snap-height derivation, nearest-snap
  selection, and the visible-content sizing invariant (at rest the content
  region equals the shorter snap height) that fixes the 2026-06-18 sheet
  cutoff / unscrollable-picker bug. The reanimated/gesture-handler component
  itself stays untested (post-launch RNTL item); the geometry is extracted as
  pure worklet-safe functions so it can run in the node env.

2026-07-01 gap-pass additions (pure-logic contracts that had no coverage;
where the logic lived inside a component/hook it was extracted to `lib/`
first, per the bottomSheetGeometry pattern):

- `__tests__/lib/messages.test.ts` — `messageForError` copy contract: stable
  `code` slugs → constant copy, HTTP-class fallbacks, TypeError → network,
  and the invariant that a raw server message / slug NEVER reaches the user.
- `__tests__/lib/invoices.test.ts` — coach-invoice banner selection math
  (`lib/invoices.ts`, extracted from `OutstandingInvoiceBanner`): only
  sent/overdue count as outstanding, pay-link deep-link only for a SINGLE
  outstanding invoice, per-currency totals, overdue flag, name fallback.
- `__tests__/lib/session-follow.test.ts` — the live-session follow path
  ALLOWLIST (`lib/session-follow.ts`, extracted from `useSessionFollow`) —
  a security boundary: exact-match only; external URLs, other zones,
  unlisted /app screens, and traversal/query/case lookalikes resolve null.
- `__tests__/lib/step-up-state.test.ts` — step-up proof expiry incl. the
  10s early-expiry in-flight margin, clear-on-signout, re-mint semantics.
- `__tests__/lib/pwned-password.test.ts` — HIBP k-anonymity check: only the
  5-char SHA-1 prefix leaves the device; breached / clean / zero-count
  padding parsing; FAIL-OPEN on HTTP + network errors; NODE_ENV=test
  short-circuit.
- `__tests__/lib/analytics.test.ts` — `trackEvent` fire-and-forget contract:
  forwards args, swallows a rejected write (no unhandled rejection).
- `__tests__/lib/bulk-suggestion.test.ts` — the bulk-categorize banner math
  (`lib/bulk-suggestion.ts`, extracted from the transactions screen): >=3
  threshold, best-count wins, merchant→name fallback, and dismissed
  merchants excluded so the next-best candidate surfaces.
- `__tests__/lib/suggestion-dismissals.test.ts` — persisted ✕-dismissals:
  corrupt-blob fail-open, oldest-evicted cap (SecureStore 2048-byte limit),
  SecureStore round-trip. (The synced discussion-points data layer is tested
  in the ROOT jest suite — `__tests__/lib/coach/discussion-points.test.ts`.)

Known remaining unit-test gaps (all need either heavy native mocks or an
extraction refactor; revisit with the RNTL sprint): `lib/queryPersist.ts`
(MMKV round-trip + clear-on-signout — the buster + boot-not-persisted rules
live in `_layout.tsx`), `lib/share-pdf.ts` (FileSystem + share-sheet IO),
`hooks/useRealtime.ts` (socket lifecycle/backoff), `stores/onboarding.ts`
(trivial setters — deliberately skipped).

Note: the repo root stays on **jest** (`npx jest` — 2,4xx web tests;
`npx jest packages/shared` for the shared-utils jest suite). Vitest is
scoped to `mobile/` only, which has its own `node_modules` — the two never
interact. Root jest/eslint configs already exclude `mobile/**`.

## Component Tests (React Native Testing Library)

- **Location (when added):** `mobile/__tests__/components/`
- Not implemented in the initial build — prioritize for the first
  post-launch sprint (`npm i -D @testing-library/react-native` then; it is
  deliberately not installed while unused).

Key flows to test when implemented:

- Login → Verify → MFA → Dashboard navigation
- Plaid link success → accounts list update
- Transaction recategorization optimistic update + rollback on error
- Budget target inline edit optimistic update + rollback on error
- Session note create → appears in list (and rollback path reopens the sheet
  with the draft intact)
- Onboarding steps complete flow
- Coach invite send → toast + roster invalidation

## E2E (Detox)

Configuration: `mobile/.detoxrc.js` (below) — test authoring deferred
post-launch. Note the project uses Expo CNG (no committed `ios/` Xcode
project or `android/` dir) — run `npx expo prebuild` before the Detox build
commands work.

```javascript
// .detoxrc.js
module.exports = {
  testRunner: { args: { config: 'e2e/jest.config.js' }, jest: { setupTimeout: 120000 } },
  apps: {
    'ios.debug': {
      type: 'ios.app',
      binaryPath: 'ios/build/Build/Products/Debug-iphonesimulator/Compound.app',
      build: 'xcodebuild -workspace ios/Compound.xcworkspace -scheme Compound -configuration Debug -sdk iphonesimulator -derivedDataPath ios/build'
    },
    'android.debug': {
      type: 'android.apk',
      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',
      build: 'cd android && ./gradlew assembleDebug assembleAndroidTest -DtestBuildType=debug'
    }
  },
  devices: {
    simulator: { type: 'ios.simulator', device: { type: 'iPhone 15 Pro' } },
    emulator: { type: 'android.emulator', device: { id: 'Pixel_6_API_34' } }
  },
  configurations: {
    'ios.sim.debug': { device: 'simulator', app: 'ios.debug' },
    'android.emu.debug': { device: 'emulator', app: 'android.debug' }
  }
};
```

Priority E2E flows when implemented:

1. Full auth flow (magic link → MFA → dashboard)
2. Bank connection (Plaid Link sandbox)
3. Budget category edit
4. Transaction recategorization
5. Coach session note creation

## Static gates (run before calling any change done)

```
cd mobile && npx tsc --noEmit         # strict, zero errors
cd mobile && npx vitest run           # unit tests
cd mobile && npx expo export --platform ios   # Metro+Hermes bundle canary
cd packages/shared && npx tsc --noEmit
npx jest packages/shared              # from repo root (jest suite for shared utils)
```

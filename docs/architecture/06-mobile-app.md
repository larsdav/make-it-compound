# 06 · Mobile App (Expo / React Native)

The native client at `mobile/` (Expo SDK 54) plus the shared package at
`packages/shared`. Greenfield rebuild (2026-06-09/10) with **full web parity**. This doc
is the architecture; build/release gotchas live in
[mobile/docs/session-handoff.md](../../mobile/docs/session-handoff.md) and the mobile
memories.

> **Hard constraint:** the mobile app can only reach the server through `/api/*` (REST),
> never Server Actions. So everything it does maps to a mirror route, and the data
> contract is `schemas/api/responses.ts` (re-exported via `@compound/shared`).

---

## 1. Stack & project shape

| Concern | Choice |
|---|---|
| Runtime | Expo SDK 54 (managed/CNG), Hermes |
| Navigation | expo-router v6 (file-based, typed routes) |
| Styling | NativeWind v4 on a **Tailwind 3** config mirroring the web brand tokens |
| Animation | Reanimated v4 (UI-thread skeletons) |
| Data | TanStack Query 5 |
| Local state | Zustand 5 |
| Forms | React Hook Form + Zod |
| Lists | FlashList (`@shopify/flash-list`) — never FlatList |
| Auth storage | `expo-secure-store` (never AsyncStorage for secrets) |
| Errors | `@sentry/react-native` |

**Not an npm workspace.** `mobile/` has its own `node_modules` + lockfile; the shared
package is linked via `file:../packages/shared`. Workspace hoisting would resolve
NativeWind against the web's Tailwind v4 and break it. `babel-preset-expo` is pinned to
the SDK line (`~54.0.11`); Metro config is `metro.config.cjs`. Root `tsconfig`/`eslint`/
`jest` **exclude** `mobile/` + `packages/`. Verification: `cd mobile && npx tsc
--noEmit && npx vitest run && npx expo export --platform ios`.

---

## 2. Navigation (`mobile/app/`)

```
mobile/app/
├── _layout.tsx          Root: providers (Query, Theme, auth boot gate), deep-link
│                        handler (compound://auth/verify), UpdateGate kill switch.
├── (auth)/_layout.tsx   login / magic-link / MFA enroll+challenge+recovery.
├── onboarding/_layout.tsx  First-run wizard → budget-method setup.
├── (app)/_layout.tsx    Tab navigator — the consumer app:
│      index (dashboard), accounts, transactions/, budget, bills, goals/, debts/,
│      reports/, analytics, forecast, taxes, interest, net-worth, subscriptions,
│      ask, calculator, coach, notifications, settings/.
└── (coach)/_layout.tsx  Coach zone (read-only on client data):
       clients/[id], settings/. May mutate only coach-owned resources.
```

**Boot/auth gate:** the root layout renders `BootSkeleton` (not a spinner) while it
resolves the stored session from secure-store; unauthenticated → `(auth)`, authenticated
→ `(app)`. Deep link `compound://auth/verify` completes the magic-link sign-in.

---

## 3. API layer (`mobile/lib/api.ts`)

The **single** typed client — screens never call `fetch()` directly.

- `BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "https://makeitcompound.com"`.
- Every method maps 1:1 to a route that exists in `app/api/`. Response types come from
  `@compound/shared` (which re-exports the root `schemas/api/responses.ts` — the server
  `satisfies` that same shape).
- Auth: attaches `Authorization: Bearer <supabase access token>` (resolved from
  secure-store; server side `lib/auth/api-user.ts`).
- Errors: non-2xx bodies are `{ error, code?, issues? }`. The client throws `ApiError`
  (with `.code`); screens **branch on `code`**, never on message text, and render user
  copy via `messageForError()` (`mobile/lib/errors/messages.ts`). 401s are handled
  silently (routine token expiry) and never reported to Sentry.
- Supporting auth: `mobile/lib/supabase.ts` (the secure-store adapter — single-write +
  chunking to dodge the 2048-byte limit and refresh-token reuse-revocation; see
  `securestore-2048-session-chunking`), `mobile/lib/step-up.ts` /`step-up-state.ts`
  (bearer step-up + MFA), `mobile/lib/auth-diagnostics.ts`.

New endpoints get a method here **plus** a key in `mobile/constants/queryKeys.ts`.

---

## 4. State & realtime

- **Server state:** TanStack Query 5 — `mobile/lib/queryClient.ts` (client config),
  `mobile/lib/queryPersist.ts` (persistence), `mobile/constants/queryKeys.ts` (the key
  registry). Data screens use pull-to-refresh.
- **Local state:** Zustand — `mobile/stores/auth.ts` (session/user), `stores/onboarding.ts`
  (wizard progress).
- **Realtime invalidation:** a WebSocket to the user's `NotificationHub` Durable Object
  pushes invalidation signals; the app invalidates the matching query keys so data
  refreshes without a TTL wait (mirrors web). Same hub drives the notifications screen.
- **Push:** FCM via `mobile/lib/push.ts` (token registered through `/api/devices`).

---

## 5. Shared package (`packages/shared`)

The web↔mobile contract and shared pure logic. Importable as `@compound/shared`.

| Path | Holds |
|---|---|
| `types/*` | Wire/domain TS types (account, transaction, budget, coach, subscription, user, api) re-exported from the root schemas. |
| `schemas/*` | Zod schemas safe to ship to RN (budget, coach, transaction, notifications). |
| `utils/*` | Pure logic shared both ways: `bills.ts` (recurring cadence math — `billsMonthTotalCents`, the web calendar's projection), `budget.ts`, `currency.ts` (integer cents), `dates.ts`, `payoff.ts`, `password.ts`. |
| `brand.ts` | **Canonical** brand tokens (source of truth); `lib/brand.ts` is the web mirror, guarded by a jest sync test. |
| `onboarding.ts`, `noteTemplates.ts` | Shared onboarding + coach note templates. |

Sync guards in `packages/shared/__tests__/` fail the root jest suite if the brand,
password policy, or payoff math diverge between platforms.

---

## 6. Theming & design system

- `mobile/contexts/ThemeContext.tsx` flips System/Light/Dark (persisted in secure-store
  under `mic-theme-mode`). The exported `colors` object (`mobile/constants/colors.ts`) is
  **theme-dynamic** (getter-backed) — read it inside render, never snapshot into a
  module constant. Dark surfaces use the near-neutral **INK** scale (`ink900` page,
  `ink800` cards); pine/mint/gold are accents.
- NativeWind semantic classes (`bg-background`, `text-foreground`, `bg-surface`,
  `border-border`) resolve via CSS variables injected by the theme provider and flip
  automatically. Opacity modifiers don't work on those var-backed tokens — use a
  dedicated token (e.g. `warningSurface`, `successSurface`).
- Skeletons: `mobile/components/skeletons/` (Reanimated opacity pulse, theme-dynamic
  `colors.muted`); every loading state is a named screen skeleton mirroring the loaded
  layout — never a spinner (exceptions: in-button + list-footer pagination). Most
  live under `screens/` (one per route); a few (e.g. `ClientCardSkeleton`) sit
  directly under `components/skeletons/` because they mirror a reusable card,
  not a whole screen — check both locations before adding a new one.
- **Shared chrome primitives (2026-07-10 UI-consistency pass) — the canonical
  way to build a new screen's chrome, not a one-off `View`:**
  `components/ui/SegmentedControl.tsx` (equal-width joined toggle) vs.
  `components/ui/Chip.tsx` (standalone rounded pill — same job, different
  shape); `components/ui/SettingsRow.tsx` (exports both `SettingsRow` and
  `SettingsSection`); `components/ui/FAB.tsx`; `components/ui/DismissButton.tsx`
  (✕ glyph with a guaranteed 44pt hit area — don't hand-roll one under
  `MIN_TOUCH_TARGET`); `components/ui/InlineAlert.tsx` (warning/info/success/
  danger callout, optional text-link action); `components/ui/SectionLabel.tsx`
  (the one canonical uppercase-eyebrow spacing rhythm); `components/layout/
  TabHeader.tsx` (tab-root header: title + optional center slot + right icon
  cluster, typography matched to the pushed-screen `Header` on purpose).

---

## 7. Conventions that are load-bearing

- **Currency:** integer cents end-to-end; inputs use `CurrencyInput` (decimal), never
  numeric free-text.
- **Touch targets:** ≥ 44pt (`MIN_TOUCH_TARGET`).
- **Tab icons are `@expo/vector-icons` Ionicons** (`TabBar.tsx`, filled/outline
  pair per tab), not emoji — a direct `package.json` dependency since the
  2026-07-10 UI-consistency pass. Other in-screen glyphs (e.g. `TabHeader`'s
  bell/gear) are still emoji strings; don't assume the whole app moved to
  Ionicons.
- **Budget route is a folder, not a screen file:** `mobile/app/(app)/budget/
  {_layout,index}.tsx` + `budget/category/[id].tsx` (the promoted former
  `CategorySheet` bottom sheet — target editor, rollover, Move Money, 6-month
  chart, recent transactions, delete). Both list and detail share
  `mobile/hooks/useBudgetMonthMutations.ts` so cache logic can't drift between
  them; `_layout.tsx` pins `initialRouteName: "index"` so the category screen
  never becomes the tab's stack root.
- **Analytics:** `trackEvent()` (`mobile/lib/analytics.ts`) — fire-and-forget, no PII,
  event must be in the server's allowlist.
- **Coach zone is read-only on client data** — no client-data write path on the coach
  REST mirrors; don't add one.
- **New aggregate fields mobile consumes are `.optional()`** in the response schema with
  a UI guard, so a mobile build shipping before the server deploy degrades instead of
  rendering NaN.
- **Date inputs:** always `DateField`; **recurring cadence:** always `@compound/shared`
  `utils/bills.ts`; **budget target editors** operate on the raw target
  (`budgetedCents − rolloverCents`).
- **Billing is login-only / store-safe (2026-06-24):** the app sells/manages no
  subscription in-app — the paywall + subscription screen are read-only and point to
  makeitcompound.com as plain text (no IAP, no checkout/portal links).
- **UpdateGate kill switch:** reads `mobile:version:ios`/`mobile:version:android` from
  KV; unset = fail-open (nobody blocked).
- **Store-review prompts:** only via `maybeRequestReview(trigger)`
  (`mobile/lib/store-review.ts`) — never call `expo-store-review` directly. Triggers
  belong at POSITIVE moments only (goal completed, fresh win, month saved) — never on
  launch, login, errors, the paywall, or settings. It self-gates (≥6th session, once
  per 120 days + per app version, 10s error quiet window, availability) and never
  throws. New error surfaces outside `ErrorState`/error toasts should call
  `noteErrorShown()`.
- **Adaptive layout (Android large screens, 2026-07-06):** width caps and the 600dp
  threshold come from `mobile/constants/layout.ts` only; branch on size via
  `useBreakpoint()` (window-based) and **never snapshot `Dimensions` at module scope**.
  Phones lock portrait at runtime (`lib/orientation.ts`; the manifest lock is rewritten
  to `unspecified` by `plugins/withAndroidAdaptiveOrientation.js`); iOS stays portrait
  via app.json. Full conventions: `mobile/CLAUDE.md` §Adaptive layout.

New-screen checklist: import types from `@compound/shared` → use `queryKeys` + `api.*` →
`<Screen>` wrapper → skeleton / `ErrorState` / `EmptyState` / content states →
pull-to-refresh → 44pt targets → `trackEvent` at meaningful actions.

Next: [07-domains-and-flows.md](07-domains-and-flows.md) — the end-to-end flows that tie
web, mobile, and the consumer worker together.

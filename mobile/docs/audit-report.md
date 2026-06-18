# Mobile Audit Report

Date: 2026-06-11
Scope: full audit of `mobile/` (feature completeness, visual consistency, math
correctness, code quality/perf) + the mid-session user reports (recurring
overrides, accounts sync stamp, Safe-to-Spend).

## Summary

- Total issues found and fixed: **17** (+3 user-reported parity gaps closed)
- Critical (wrong data / silent corruption): 2
- High (wrong numbers shown / broken platform behavior): 6
- Medium (parity gaps, UX): 6
- Low (polish, perf, tokens): 6

Baseline state was strong: `tsc --noEmit` 0 errors, zero `any` /
`@ts-ignore` / `console.log` / `FlatList` / AsyncStorage usages, all lists on
FlashList with skeleton/error/empty states, destructive actions all behind
confirmation sheets, tokens stored in SecureStore only, 401s excluded from
Sentry.

## Issues fixed

### Critical — math / data corruption

1. **Budget target edit pre-filled the envelope, not the target**
   (`app/(app)/budget.tsx`, both the category sheet and the inline row
   editor). `budgetedCents` is target + rollover; pre-filling it and saving
   wrote the rollover INTO the target, compounding the envelope every month
   for any rollover-enabled category. Both editors now prefill
   `budgetedCents − rolloverCents` and compare against that raw target before
   saving.
2. **Bills "Monthly bills total" used flat per-merchant sums**
   (`app/(app)/bills.tsx`). Weekly bills counted once (~4× understated),
   quarterly/annual bills counted in every month. Now uses the same
   occurrence-projection math as the web bills calendar via new shared
   helpers (`packages/shared/utils/bills.ts`: `projectSubMonthlyDays`,
   `billHitsMonth`, `billsMonthTotalCents` — unit-tested) over new additive
   wire fields `lastDate` / `anchorMonth` / `expectedCents` on `GET
   /api/bills`. The "still to come" callout now sums remaining occurrences
   instead of `typicalDay >= today` merchants.

### High — wrong numbers / broken platform behavior

3. **Subscriptions row showed per-charge amount labeled "/mo"** — a $120
   quarterly sub displayed "$120/mo". Rows now show
   `monthlyCents / max(1, frequencyMonths)` (the same monthly-equivalent the
   header total already used, matching web's
   `recurringMonthlyEquivalentCents`).
4. **Ordinal suffix bug** — subscriptions rendered "21th/22th/23th/31th"
   (inline ternary only handled 1/2/3). Added shared `ordinal()`
   (`packages/shared/utils/dates.ts`, tested incl. 11–13) and used it in
   bills + subscriptions.
5. **`-$0.00` on zero amounts** — `TransactionRow` renders `-amountCents`;
   a $0 transaction produced negative zero, which `Intl.NumberFormat`
   formats as "-$0.00". `formatCurrency` now normalizes `-0` (tested).
6. **Android date pickers fundamentally mis-mounted** — 7 screens rendered
   `<DateTimePicker>` inline (incl. two side-by-side in the date-range
   sheets). On Android the component is a one-shot dialog: it pops on mount,
   can't be reopened after dismissal, and two mounted at once stack two
   dialogs. New `components/ui/DateField.tsx` (iOS: native inline compact
   picker; Android: field row → imperative `DateTimePickerAndroid.open()`),
   adopted at all sites: consumer transactions (range + manual create),
   pay-schedule, coach client transactions (range), coach notes session
   date, `GoalFormSheet`, `CoachWorkflows`.
7. **Accounts "Synced X ago" disagreed with web** (user report). Web stamps
   groups with `plaid_items.last_synced_at`; mobile used the max
   `accounts.balance_updated_at`, which moves on the balance-cache cadence.
   `GET /api/accounts` now returns `lastSyncedAt` (item-level, via LEFT
   JOIN) and the mobile group header uses it.
8. **"Yesterday" header label DST edge** — computed as `now − 86,400,000ms`,
   which lands on the wrong calendar day across DST transitions; now walks
   the calendar back one day (`setDate(getDate() − 1)`).

### Medium — parity gaps / UX

9. **No "Uncategorized" transactions filter** — server + web support
   `category_id=uncategorized`; mobile silently had no way to find
   uncategorized rows. Chip added on the consumer AND coach client
   transactions screens.
10. **Recurring overrides had no mobile path** (user report: "unable to set
    the frequency of a bill on mobile or mark something as not a bill").
    New REST mirror `POST /api/recurring/overrides`
    (ops `exclude` / `clear` / `set_frequency`, calling the same
    `lib/recurring-overrides` helpers as the web Server Actions +
    `invalidateRecurringCaches`). Mobile: `components/RecurringOverrideSheet.tsx`
    (web's exact frequency option list; "This isn't a bill" with post-action
    Undo banner) wired to row taps on both the bills and subscriptions
    screens.
11. **Safe-to-Spend missing on mobile** (user report). `GET
    /api/mobile/dashboard` now computes `safeToSpendCents` /
    `safePerDayCents` with the web hero's exact formula (income − spend −
    upcoming unseen bills − `computeEarmarked` goal earmarks); the mobile
    dashboard shows the hero card ("Safe to spend $X · ≈$Y/day · N days
    left", "Over your plan" when negative, em-dash when no income yet). The
    fields are optional in the contract and the card hides when absent so an
    old server can't render $NaN (deploy ordering).
12. **Goal dates rendered raw** ("Target date 2026-08-01") on the goals list
    + detail — now formatted via shared `formatDate` (which also parses
    date-only strings as local, avoiding the UTC day-shift).
13. **Net-worth snapshot launch guard was cross-user** — module-level
    boolean meant a second account signing in within one launch never
    recorded its snapshot; now keyed by user id.
14. **Bills header copy** corrected to "This month's bills" (it's an
    occurrence total, not a normalized monthly figure).

### Low — design tokens / perf

15. **Hardcoded hex colors eliminated** (~30 occurrences across 21 files).
    New semantic tokens in `constants/colors.ts`: `onPrimary`,
    `warningSurface`, `dangerSurface`, `backdrop`, `shadow`, `ripple`,
    `categoryFallback`; the auth welcome subtitle now derives from
    `colors.cream`. The only remaining literals are the category color
    PRESETS in `settings/categories.tsx`, which are data values mirroring
    the web `CategoriesManager` palette byte-for-byte (kept deliberately).
16. **List-item memoization** — `TransactionRow` and `CategoryCard` are now
    `React.memo`; the transactions screen renders rows through a memoized
    `TxnListRow` wrapper with stable `useCallback` handlers + a stable
    `renderItem`, so pagination/refetch/sheet state changes no longer
    re-render every visible row.
17. **`colors` import missing after token sweep in `Card.tsx`** (caught live
    via HMR) — fixed; all other touched files verified to import `colors`.
18. **`BottomSheet` pan-vs-scroll + content cutoff** — the Pan gesture now
    wraps only the grab handle (was the whole sheet, so it stole vertical
    drags and inner `ScrollView`/`FlashList` content couldn't scroll — e.g.
    the envelope-assignment picker appeared to be "missing options"). The
    content region is also sized to the VISIBLE window (`heights[1] −
    translateY`) so a list's tail no longer falls below the fold at the
    lower snap (the category-picker "cutoff"). Every sheet whose primary
    content is a scroll view was given `flex: 1` so it fills and scrolls the
    bounded body (was `maxHeight: 360` / unbounded): the method bucket/category
    pickers (`MethodBucketCard`, `EnvelopeSection`, `ZeroBasedSection`,
    `CustomSection`), the budget category/cover/add sheets, and the
    goal/debt/category/account/transaction/recurring form sheets. Plain-`View`
    sheets (short forms) were left as-is — overflowing content was already
    off-screen at the resting snap before this change, so reachability via
    drag-up is unchanged.

## Math verification (audited, found correct)

- `calcPercentUsed` / `getBudgetStatus`: zero-budget guarded (0 spend → 0%,
  any spend → 100%), negatives clamped; progress bars clamp fill at 100%
  while text shows true overage; thresholds 75/100 match web.
- Division-by-zero sweep: every `%` shown is guarded (`totalSpend > 0`,
  `Math.max(1, …)` denominators in all bar charts, `TrendChip` returns null
  for `previousCents <= 0`, goal percent guards `targetAmount > 0`,
  `ProgressArc` clamps 0–100). No `NaN%` / `Infinity%` paths found.
- Currency: integer cents end-to-end; single `formatCurrency` formatter
  everywhere; `CurrencyInput` is decimal-pad magnitude-only; manual
  transaction create sends the decimal-string contract; debit/credit
  coloring uses sign-negation consistently with the Plaid
  positive-for-spend convention.
- Net worth: assets − |credit/loan| matches the web dashboard; bar charts
  anchor to the min/max range so negative net worth renders correctly.
- Calculator: monthly compounding, contributions at month end, year sampling
  ≤12 bars — matches `/app/interest`.
- Forecast/running balance: client recompute mirrors `lib/forecast-build.ts`
  outputs (verified inputs/outputs, low-week threshold + `moreLowWeeks`).
- Budget totals: rows exclude income + archived categories; envelope =
  amount + rollover everywhere; cover sheet validates positive amounts and
  maps the stable error codes.
- Date grouping: transaction dates parsed as LOCAL dates (`parseApiDate`);
  group keys are the raw `YYYY-MM-DD`; newest-first ordering from the
  server is preserved.

## Performance / quality baselines

- `npx tsc --noEmit`: 0 errors (mobile + root).
- `npx vitest run` (mobile) and `npx jest packages/shared` + accounts route
  tests: green (see verification section of session-handoff).
- FlashList everywhere; `getItemType` on the mixed header/row list; stable
  `keyExtractor`s (ids / merchant keys — no indexes).
- Timers/listeners: the debounce timeout, `AppState` listeners (dashboard,
  realtime), and the realtime socket all clean up on unmount; reconnect
  backoff caps at 30s and tears down in background.
- Bundle: no moment.js, no storybook/reactotron/flipper, single React copy
  (separate mobile lockfile).

## Remaining known issues (not fixed, with reasons)

- **Category color presets** in `settings/categories.tsx` are intentional
  hex data values (see #15).
- **Sub-monthly "upcoming" badges on bill rows** still use `typicalDay`
  (display-only); totals use the occurrence projection.
- **Server deploy required**: bills fields, `/api/recurring/overrides`,
  accounts `lastSyncedAt`, dashboard safe-to-spend are server changes —
  mobile hides/degrades gracefully until both envs are deployed.

## Conventions established (added to mobile/CLAUDE.md guidance)

- Date inputs always go through `components/ui/DateField` — never render
  `@react-native-community/datetimepicker` inline (Android one-shot-dialog
  semantics).
- Recurring cadence math comes from `@compound/shared` `utils/bills.ts` —
  never sum `typicalCents` per merchant for a monthly figure.
- Budget target editors operate on `budgetedCents − rolloverCents`.
- New aggregate fields consumed by mobile must be optional in
  `schemas/api/responses.ts` and guarded in the UI until both envs deploy.
- All colors come from `constants/colors.ts` tokens; user-pickable category
  color presets are the one sanctioned hex list.

## Dark Mode Implementation (2026-06-11 ink pivot)

- **Token architecture:** three layers — brand primitives in
  `packages/shared/brand.ts` (never referenced by components), semantic
  `lightTokens`/`darkTokens` (same file), and the mobile mapping in
  `constants/colors.ts` (getter-backed theme-dynamic `colors` object +
  `useColors()`); NativeWind semantic classes resolve through CSS variables
  injected by `ThemeProvider` via `vars()`.
- **Dark palette:** near-neutral ink surfaces (`#0E1512` page, `#151F1B`
  card, `#1A2520` elevated, `#1F2C27` input/skeleton/track), low-alpha-white
  borders, warm near-white text (`#F0F2F1`); mint/pine/gold are accents.
  Primary button fill `pineDeep #1A8560`; error family `#F28B82`.
- **Persistence:** Settings → Appearance (System/Light/Dark) in secure-store
  `mic-theme-mode`; "System" follows the OS. Status bar, Android nav-bar
  button style, keyboard appearance, and splash (dark variant `#0E1512`)
  follow the resolved theme.
- **Verified contrast ratios (WCAG):** textPrimary on page 16.5, on card
  15.0; textSecondary 7.0; textTertiary 3.5 (≥3:1, captions only); mint on
  card 8.1; gold-light on card 9.8; error on card 7.1; white on pineDeep
  4.6; tabBarInactive ≈3.0 (icon-only).
- **Known limitations:** ~~web portal dark mode still renders the older
  deep-evergreen surfaces~~ (resolved 2026-06-11 — the web portal adopted the
  ink scale and `packages/shared/brand.ts` is now the canonical token source
  mirrored by `lib/brand.ts`); no per-illustration dark raster variants exist (the app has no raster
  illustrations — empty states are icon-based and token-colored); not yet
  visually passed on a device/emulator this session.

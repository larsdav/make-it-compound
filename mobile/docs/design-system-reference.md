# Make It Compound — Mobile Design System (reference)

> **For the Claude Design agent.** This is a **reference spec**, not live-rendered
> components. The mobile app is **React Native** (Expo 54, RN 0.81, NativeWind 4),
> so its components can't render in the browser-based design tool the way the web
> DS does. When you design a **mobile** screen, target the real components, tokens,
> and rules below so the output maps onto shippable RN code. The **brand is shared
> with the web DS** — same palette, same component concepts — so the web design
> system already represents the visual language; this adds the mobile specifics.

## Brand tokens (shared source: `packages/shared/brand.ts`)

Tokens live in `mobile/constants/` and resolve from the same canonical brand file
the web uses. **Never hardcode a hex** — use a semantic token.

**Colors** (`constants/colors.ts`) — theme-dynamic (light / near-neutral *ink* dark):
- Semantic: `background`, `foreground`, `surface` (cards), `muted` / `mutedForeground`,
  `border`, `primary`, `accent`, `success`, `warning`, `danger`, `onPrimary`,
  `warningSurface`, `dangerSurface`, `backdrop`, `shadow`, `ripple`.
- Brand primitives: `evergreen`, `pine`, `gold`, `goldLight`, `goldDeep`, `mint`,
  `ink`, `sage`, `paper`, `offwhite`.
- **NativeWind semantic classes** (var-backed, flip with theme): `bg-background`,
  `bg-surface`, `text-foreground`, `text-muted-foreground`, `border-border`,
  `bg-primary`, `text-primary`, … Opacity modifiers (`bg-primary/50`) do **not**
  work on these — use a dedicated token (`warningSurface`).
- Dark mode = near-neutral **ink** surfaces (`#0E1512` page, `#151F1B` cards); pine/
  mint/gold are accents, not surfaces. Primary button fill in dark = `pineDeep`
  (`#1A8560`), not flat pine (contrast).

**Spacing** (`constants/spacing.ts`): `xs 4 · sm 8 · md 12 · lg 16 · xl 24 · 2xl 32 · 3xl 48`.
**Radius**: `sm 6 · md 10 · lg 16 · full 9999`. **`MIN_TOUCH_TARGET = 44`** (every
interactive element ≥ 44pt).
**Typography** (`constants/typography.ts`): **Inter** (body) / Inter Display; sizes
`xs · sm · base · lg · xl · 2xl · 3xl · display`; weights `400 / 500 / 600 / 700`.

## Component inventory (`mobile/components/ui/`)

Import from `@/components/ui`. ~27 components:

**Forms & actions**
- `Button` — `variant` `primary|secondary|ghost|danger`, `size` `sm|md|lg`,
  `loading`, `disabled`, `title`/`children`, `leftIcon`. (Note: mobile has a
  **`danger`** variant the web DS doesn't.) Primary = evergreen (pineDeep in dark).
- `Input` — labeled text field; theme-aware `keyboardAppearance`.
- `CurrencyInput` — integer-cents money entry (`inputMode="decimal"`); **always**
  use this for money, never a numeric free-text field.
- `DateField` — date picker field (never mount the native datetimepicker inline).

**Display**
- `Card`, `Badge` (`variant`), `CurrencyDisplay`, `BudgetProgressBar`, `ProgressArc`,
  `TrendChip`, `MerchantAvatar`.
- Domain cards: `AccountCard`, `CategoryCard`, `TransactionRow`, `CoachCard`
  (+`CoachAvatar`), `ClientCard`, `ClientMethodSummary`, `NoteCard`, `InsightCard`.

**Feedback & states**
- `Skeleton` family (`Skeleton`, `SkeletonText`, `SkeletonHeading`, `SkeletonAmount`,
  `SkeletonAvatar`, `SkeletonProgressBar`, `SkeletonBadge`) + `SkeletonRow`.
- `EmptyState`, `ErrorState`, `Toast` (`ToastProvider`/`useToast`), `OfflineBanner`.

**Overlays**
- `BottomSheet`, `ActionSheet` (mobile's modal/menu patterns — not web dialogs).

## Mobile conventions (follow when designing mobile screens)

- **Lists** use `FlashList` (`@shopify/flash-list`), never `FlatList`.
- **Loading** = the screen's named **skeleton** (wireframe of the real screen),
  never a full-screen spinner. Empty → `EmptyState`; error → `ErrorState` w/ retry.
- **Money** = integer cents end-to-end; display via `CurrencyDisplay`, enter via
  `CurrencyInput`.
- **Touch targets** ≥ 44pt. **Currency/colors** only from tokens.
- **Screen scaffold**: wrap screens in `<Screen>` (handles theme remount, safe-area).
  Pull-to-refresh on data screens.
- **Coach zone is read-only on client data** — coach screens mutate only
  coach-owned resources.
- **Dark mode**: test OS light, OS dark, and the in-app override
  (`settings/appearance`). Read `colors.x` inside render (theme-dynamic getters) —
  never snapshot into a module constant.

## Web ↔ mobile parity

Mobile mirrors the web design system: same brand tokens, same component set
(Button/Input/Card/Badge/Skeleton/…), same dark-mode ink palette. A design produced
for the **web** DS translates directly to these mobile components — match the
component by role (web `Button` → mobile `Button`, web `Input` → mobile `Input`,
web `Card` → mobile `Card`). The main mobile-only pieces are the overlay patterns
(`BottomSheet`/`ActionSheet`) and the domain cards.

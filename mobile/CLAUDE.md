# Compound Mobile — Local Context

Root `CLAUDE.md` is the operational playbook (Mobile Development rules, deploy,
parity). This file adds the mobile-local conventions that are easiest to get
wrong in place. Read [docs/session-handoff.md](docs/session-handoff.md) before
any substantial mobile work.

## Toasts & native modals

A RN `<Modal>` paints in a separate native window ON TOP of the app root, so a
toast rendered only by `ToastProvider` at the root is HIDDEN behind any open
sheet — the user sees the action silently do nothing (the 2026-06-25 home-value
"Get Estimate" bug). The fix: `ToastOutlet` (in `components/ui/Toast.tsx`)
reads the shared toast context and is rendered BOTH at the root AND inside every
`<Modal>`-based overlay (`BottomSheet`, `ActionSheet`). Modals preserve React
context, so the in-modal outlet shows the same toast on top of the sheet; the
root copy sits harmlessly behind it. **Any new component that renders a native
`<Modal>` must render `<ToastOutlet />` inside it** — guarded by
`__tests__/components/toastOverModal.test.ts`. For form-style sheets, prefer an
inline error (e.g. `AddHomeSheet`) over a toast anyway.

## Dark Mode

The app uses the semantic token system in `constants/colors.ts`, resolved from
`packages/shared/brand.ts` (`lightTokens` / `darkTokens`).

**Dark palette philosophy (2026-06-11 ink pivot):**
Dark surfaces are near-neutral ink (`ink900 #0E1512` page, `ink800 #151F1B`
cards, `ink750 #1A2520` sheets/popovers, `ink700 #1F2C27` inputs/skeletons/
progress tracks) — near-black with a faint green undertone, NOT all-green.
The brand greens (Pine `#1C8A64`, Mint `#5FC79B`) and gold (`#F2BD55`) are
accent colors that pop against these neutral surfaces. Green = interactive/
active/success, gold = warning/premium, low-alpha white = borders/structure.
The deep-evergreen `dark-900…100` scale still exists for decorative brand
surfaces (gradients, featured cards) only. (The web portal adopted the same
ink scale on 2026-06-11 — both platforms now share one dark palette, and
`packages/shared/brand.ts` is the canonical token source for all four
definition sites.)

**Rules:**
- Never hardcode a hex value in a screen or component; never reference brand
  primitives directly — add/use a semantic token.
- Inline styles / SVG / Reanimated / third-party props: read `colors.token`
  inside render (the object is getter-backed and theme-dynamic — never
  snapshot `colors.x` into a module-level constant), or `useColors()` when
  re-render on theme flip must be guaranteed.
- **How an in-app theme flip actually reaches inline reads:** toggling the
  theme updates `ThemeProvider` state, which re-renders only its context
  consumers; a screen subtree otherwise bails out (stable `children` prop), so
  var()-backed NativeWind classes flip live but inline `colors.x` reads would
  keep their stale value. `components/layout/Screen.tsx` closes this: it
  consumes `useTheme()` and **re-keys its root View on `resolved`**, so every
  mounted screen's body (incl. memoized FlashList rows) remounts on a
  light↔dark flip and all inline reads re-evaluate. Consequence: a theme
  toggle resets screen-local transient state (scroll, unsaved inputs) — fine
  for a deliberate, rare action. Chrome rendered OUTSIDE `Screen` (the
  navigator's `TabBar`, root `Toast`/`OfflineBanner`) can't ride the remount,
  so those consume `useColors()` directly. If you add persistent UI outside
  `Screen`, do the same.
- NativeWind: use the semantic classes (`bg-background`, `bg-surface`,
  `text-foreground`, `text-muted-foreground`, `border-border`, …) — they are
  var()-backed and flip live. Opacity modifiers (`bg-primary/50`) do NOT work
  on var()-backed tokens — use a dedicated token (`warningSurface`, …).
- Dark `colors.muted` is `ink700 #1F2C27` — deliberately LIGHTER than the
  card so skeletons, ProgressArc tracks, and washes stay visible on cards.
- Primary button fill in dark is `pineDeep #1A8560`, not flat pine — white
  labels on `#1C8A64` fail WCAG 4.5:1 (4.31).
- The Appearance screen is `(app)/settings/appearance` (System default /
  Light / Dark); preference persists in secure-store `mic-theme-mode`.
- System chrome follows the resolved theme automatically (root `_layout.tsx`):
  StatusBar style, Android nav-bar button style (`expo-navigation-bar`;
  edge-to-edge means only the button style is settable), and keyboard
  appearance (`Input` wrapper + the direct `TextInput`s in auth OTP cells and
  the coach note editor pass `keyboardAppearance={resolved}`).
- Splash: `app.json` expo-splash-screen plugin carries
  `dark.backgroundColor #0E1512`; light stays `#FBFAF4`.
- The category color presets in `settings/categories.tsx` are the one
  sanctioned hex list (user-pickable data, mirrors the web manager).
- Always test both OS light and OS dark (and the in-app override) before
  shipping a new screen.

**Verified contrast (2026-06-11, WCAG):** `#F0F2F1` on page 16.5 / on card
15.0; textSecondary 7.0+; textTertiary 3.5 (≥3:1 captions only); mint on card
8.1; gold-light on card 9.8; `#F28B82` error on card 7.1; white on
`pineDeep` 4.6. tabBarInactive ≈3.0 (icons, ≥3:1).

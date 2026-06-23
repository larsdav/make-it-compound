# design-sync notes — Make It Compound UI

## Mobile reference (guidelines)

The mobile app is React Native (Expo/NativeWind) and **cannot** live-render in the
browser-based design tool. Instead, a **reference spec** lives at
`mobile/docs/design-system-reference.md` and is synced into the project's
`guidelines/` via `cfg.guidelinesGlob`. It catalogs the mobile tokens, the ~27
`mobile/components/ui` components, and mobile conventions so the design agent is
mobile-aware. NOTE: the glob emits `guidelines/design-system-reference.md`
(basename) on the next full rebuild; a one-time manual upload placed it as
`guidelines/mobile-design-system.md` — a future close-out reconciliation will
normalize the name (delete the manual one, add the glob one). Harmless either way.
A faithful *rendered* mobile DS would be a separate react-native-web project.

## What this sync is

An **off-script `package`-shape sync** of an app (not a packaged design system).
This repo is a Next.js app with no component-library `dist/`, so the converter
is driven against a **synthesized entry barrel** + a **pre-compiled Tailwind
sheet**. Project: `Make It Compound — UI`
(`abed1fbf-b589-4782-853b-dd976210b0d1`).

**Scope (14 components, 6 groups — expanded 2026-06-23):**
- Actions: Button, ThemeToggle
- Forms: Input, Select, Checkbox  ← **net-new real components** created in
  `components/ui/` during this sync (the app previously used raw `<input>`s).
- Display: Badge, Card, Avatar, Accordion
- Overlays: HelpHint, Tooltip
- Loading: Skeleton (family)
- Marketing: SectionHeading, PageHero

Components live across `components/ui/`, `components/portal/` (Tooltip,
ThemeToggle), and `components/layout/` (PageHero).

**Grouping is driven by re-export stubs**, not app-source edits: each component
has a stub at `.design-sync/groups/<Group>/<Name>.tsx`; `cfg.srcDir` points at
`.design-sync/groups` so the converter derives the section name from the folder.
The stubs are docs/grouping only — the bundle is built from `entry.tsx` against
the real components. To add/regroup a component: create its stub in the right
group folder, add it to `componentSrcMap`, `entry.tsx`, and `dtsPropsFor`.

`ThemeToggle` renders without a `ThemeProvider` (its context has a default →
shows "system" active). `Tooltip`/`HelpHint` open states are interaction-only
(static capture shows the closed trigger). `PageHero` is full-bleed →
`cfg.overrides.PageHero.cardMode = "single"`.

## Build pipeline (the off-script bits)

- **`.design-sync/entry.tsx`** — barrel that named-re-exports the default-export
  ui components (+ the whole `Skeleton` family) so the converter can bundle them
  into `window.MakeItCompound`. Passed via `--entry`.
- **`.design-sync/shims/next-link.tsx` + `next-image.tsx`** — render shims so the
  bundle works outside Next.js. Wired via `paths` in
  **`.design-sync/tsconfig.build.json`** (`cfg.tsconfig`), which esbuild's paths
  plugin consumes (`next/link`/`next/image` → shims, `@/*` → repo root).
- **`.design-sync/build-css.mjs`** (`cfg.buildCmd`) — compiles a standalone
  Tailwind v4 sheet from `app/globals.css` via the repo's own
  `@tailwindcss/postcss`, scoped with `source(none)` + `@source` to the synced
  surface. **Run it before every converter build** (the driver does, via
  `cfg.buildCmd`). Output → `.design-sync/.cache/ds-styles.css` (`cfg.cssEntry`).
- **`componentSrcMap` + `dtsPropsFor`** in config define the 8 components and
  their prop contracts by hand — there's no shipped `.d.ts` to extract from.
  **If a component's props change, update `dtsPropsFor` to match.**

## Why the CSS has a safelist

`app/globals.css` uses `@theme inline`, so Tailwind bakes hex into utilities and
a scoped compile emits **only the classes the components themselves use**. A
design agent needs a usable brand vocabulary, so `build-css.mjs` force-generates
a curated set via `@source inline(...)` — this IS the palette the conventions
header documents. **If you cite a new brand class in `conventions.md`, add it to
the safelist** or it won't resolve.

## Known render warns (triaged — not failures)

- **HelpHint** open popover is interaction-driven; the static capture shows the
  closed inline `?` trigger. Expected — graded good.
- `tokens: 1 missing, below threshold` on validate — a single unreferenced
  custom property; non-blocking.

## Re-sync risks / watch-list

- **ALWAYS run `node .design-sync/build-css.mjs` immediately before the driver
  OR `package-build.mjs`.** Neither runs `cfg.buildCmd` automatically (confirmed
  2026-06-23 — a stale sheet made a new `Switch` render invisible because
  `w-11`/`translate-x-*` weren't compiled). The CSS is content-scanned from
  `components/ui` + `components/portal/*` + `components/layout/PageHero` +
  `.design-sync/previews` + the safelist; any NEW component with novel utility
  classes needs a fresh build-css or those classes silently won't ship.
- When grepping the compiled CSS to verify a class shipped, remember Tailwind
  escapes `:` and `.` in selectors (`dark\:bg-ink-800`, `translate-x-0\.5`) —
  naive `grep -F 'dark:bg-ink-800'` gives false negatives.
- **`dtsPropsFor` is hand-maintained.** It will silently go stale if a
  component's props change. Re-read the 8 `components/ui/*` files on a re-sync
  and reconcile.
- **Windows file lock:** `http-serve.mjs` holds `ds-bundle/` open — `TaskStop`
  it before any rebuild or you get `EPERM` on the OUT reset.
- **Skeleton family:** all 8 skeleton exports ship in the bundle, but only
  `Skeleton` has a component card/`.d.ts`. Intentional (the rest are trivial
  variants); the `Skeleton` preview demonstrates the family.
- **Tokens are not CSS vars** in the output (`@theme inline`) — the agent must
  use utility classes, never `var(--color-*)`. The conventions header says so.
- New `components/ui/*` files are NOT auto-added — extend `componentSrcMap`,
  `dtsPropsFor`, the `entry.tsx` barrel, and (if needed) the CSS safelist.
- Local `.review.html` serve printed no port line on this Windows session
  (0-byte output); review was done from the captured sheets + the live project.

# Make It Compound — Logo & Brand Assets

The mark is four "pillars," each ~1.6× the height of the last, tracing an accelerating curve to a gold payoff. It's the idea of compounding made literal: small consistent inputs accumulating into exponential results. The icon + **Compound** alone is the app lockup; the full "Make It Compound" is the brand lockup.

## Taglines

- **Customer-facing (default):** *"Every dollar, building on the last."* — every
  surface a consumer sees (marketing site, app, emails, PDFs). Code constant:
  `copy.tagline` in `lib/copy.ts` (web) / `mobile/constants/copy.ts` (mobile).
- **Coach-facing:** *"Coach the habit. Compound the results."* — every surface
  whose AUDIENCE is a coach. Code constant: `copy.taglineCoach`. Wired
  (2026-07-09) into: all coach-recipient emails (both email shells select by
  `audience`), the coach's client-snapshot PDF footer, and the marketing footer
  on `/coaches*` + `/for-coaches`. The rule is by recipient, not topic: mail a
  CLIENT receives about their coach keeps the customer tagline, and mixed
  surfaces (auth emails, mobile login) stay on the default.

## Palette

| Role | Name | Hex |
|------|------|-----|
| Primary | Evergreen | `#0E5A41` |
| Primary (light end of gradient) | Pine | `#1C8A64` |
| Accent / "payoff" | Gold | `#D9952B` → `#F2BD55` |
| Curve / highlight | Mint | `#5FC79B` |
| Wordmark / text | Ink | `#11281F` |
| Muted text ("MAKE IT") | Sage | `#5B7567` |
| Light surface | Paper | `#FBFAF4` |
| Reversed text/marks on dark | Off-white | `#F4FAF6` |
| Dark surface (app icon bg) | Deep evergreen | `#0F624A` → `#0A3B2B` |

Pills use the Evergreen→Pine vertical gradient; the payoff pill uses the Gold gradient.

## Typography

The wordmark is **Inter Display** — ExtraBold for "Compound," SemiBold (tracked +5) for "MAKE IT." In the master logo files the wordmark is **converted to outlines**, so the SVGs render identically anywhere with no font dependency.

For the product UI and body copy, use **Inter** (the text-optimized cut). Both are free and self-hostable — install `inter-ui` or `@fontsource/inter` / `@fontsource/inter-display` so you're not dependent on Google's CDN.

If you ever want to *edit* the wordmark text, re-typeset it in Inter Display and re-outline rather than retyping over the paths.

## Which file to use where

- `logo-horizontal.svg` — the default. Light backgrounds, site header, email signatures.
- `logo-horizontal-reversed.svg` — same lockup for dark backgrounds (footer, dark hero).
- `logo-stacked.svg` — when width is tight or you need a squarer footprint (app store listing, merch, avatars).
- `wordmark.svg` — text only, when the icon already appears nearby.
- `icon.svg` — the full mark on its own. Use at **24px and up**.
- `icon-simple.svg` — simplified mark (chunkier pills, no curve/nodes) for small sizes; source for the favicons.
- `logo-mono-ink.svg` / `logo-mono-white.svg` — one-color, for single-color print, stamps, partner co-branding, or photo overlays.
- `app-icon.svg` + `icon-180/192/512.png`, `apple-touch-icon.png` — mobile/PWA home-screen icon (rounded square, dark bg).
- `app-icon-maskable.svg` / `icon-maskable-512.png` — Android adaptive (maskable) icon, full-bleed with the mark in the safe zone.
- `favicon.ico` (16/32/48 bundled) + `favicon-16/32/48/64.png` — browser tabs.
- `og-image.svg` / `og-image.png` (1200×630) — Open Graph / Twitter social cards.

## Clear space & minimum size

Keep clear space on all sides equal to the width of one pill (the icon's basic unit). Don't crowd the lockup with other elements inside that margin.

Minimum sizes: horizontal lockup ~120px wide on screen; icon 24px; favicon down to 16px (use `icon-simple` / the favicon PNGs, not the full icon, below ~32px).

## Don'ts

Don't recolor the mark outside the palette, stretch or skew it, add drop shadows or outlines, rotate it, or place the full-color version on a busy or low-contrast background (use the reversed or mono version instead). Don't rebuild the wordmark in a different typeface.

## Next.js (App Router) wiring

Drop these in your `app/` directory and Next handles the tags automatically:

- `app/favicon.ico`
- `app/icon.svg` (use `icon-simple.svg` here, or a copy of the favicon source)
- `app/apple-icon.png` (the 180px Apple touch icon)

For PWA `manifest.webmanifest`, reference `icon-192.png`, `icon-512.png`, and `icon-maskable-512.png` (the last with `"purpose": "maskable"`). For social, set `openGraph.images` / `twitter.images` to `og-image.png`.

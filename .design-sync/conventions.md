# Make It Compound — UI primitives

A small set of brand primitives from the Make It Compound budgeting app
(`window.MakeItCompound`). Compose with these for any Make It Compound screen.

## Setup — no provider, just the stylesheet

The components are self-contained: there is **no provider or theme wrapper to
mount**. They render styled as soon as the bundled `styles.css` is loaded
(already wired). Don't add a context provider — none is read.

**Light is the default.** Dark mode is **class-based**: wrap a subtree in
`<div className="dark">…</div>` and the components' `dark:` classes (cards,
inputs, avatars, skeletons) activate, along with any `dark:` utilities you add.
The marketing-style pieces (`SectionHeading`, `Accordion`, and `Button`'s
`light` variant) are designed for light surfaces.

## Styling idiom — Tailwind v4 utility classes

Style the **components** through their **props** (not classes); style your own
**layout/glue** with the brand utility classes below. They're real classes in
the shipped sheet — use them, don't invent new color names (an off-palette
class like `bg-teal-500` won't resolve).

**Color families** (prefix `bg-` / `text-` / `border-`):

| Family | Classes |
|---|---|
| Primary brand | `brand-green` (#0E5A41 evergreen), `brand-gold` (#D9952B), `brand-gold-light`, `brand-black` (ink #11281F), `brand-cream` (paper bg), `brand-green-light` |
| Palette | `evergreen` · `pine` · `gold` · `gold-light` · `gold-deep` · `mint` · `ink` · `sage` · `paper` · `offwhite` |
| Status | `success` · `warning` · `danger`, each with a soft surface tint: `bg-success-soft` · `bg-warning-soft` · `bg-danger-soft` |
| Dark surfaces (use with `dark:`) | `ink-900` (page) · `ink-800` (card) · `ink-750` (elevated) · `ink-700` (input/skeleton) · `ink-600`→`ink-300` (dividers/borders/muted) · `pine-deep` (primary button) · `mint` (accent) · `ink-50` (text) |

**Rules baked into the palette:**
- **Gold as text must be `text-gold-deep` on light** — flat `gold` fails AA on
  white; reserve `gold`/`gold-light` for fills and accents.
- **Card radius is `rounded-2xl`**; pills and avatars are `rounded-full`;
  buttons `rounded-xl`–`rounded-2xl`. Surface elevation is `shadow-sm`.
- Dark mode is **not all-green**: surfaces are the near-neutral `ink-*` scale;
  `pine`/`mint`/`gold` are accents on them (mint = interactive/success,
  gold = warning/premium).

**Component props** (see each `<Name>.d.ts` for the full contract):
- `Button` — `variant` `primary|secondary|ghost|light`, `size` `sm|md|lg`,
  optional `href` (renders an anchor).
- `Badge` — `variant` `green|gold|default`.
- `Avatar` — `name` (required; initials fallback), optional `src`, `size`
  `sm|md|lg`.
- `Card` — surface wrapper; pass padding via `className` (`p-6`).
- `SectionHeading` — `title`, `eyebrow`, `subtitle`, `align` `left|center`,
  `goldAccent`.
- `Accordion` — `items: { question, answer }[]`.
- `HelpHint` — inline click-to-open popover; `children` is the explanation,
  optional `learnMoreHref`.
- `Skeleton` family — `Skeleton`, `SkeletonText`, `SkeletonHeading`,
  `SkeletonAmount`, `SkeletonAvatar`, `SkeletonCard`, `SkeletonProgressBar`,
  `SkeletonBadge`. Build loading states as a wireframe of the real screen
  (never a spinner).

## Where the truth lives

- `styles.css` (and the `@import "./_ds_bundle.css"` it pulls in) is the full
  token + utility surface — read it before styling.
- Each `<Name>.d.ts` is the prop contract; each `<Name>.prompt.md` shows usage.

## Idiomatic example

```tsx
import { Card, Badge, Button } from "window.MakeItCompound";

<Card className="p-6 max-w-sm">
  <div className="flex items-center justify-between">
    <span className="text-sm font-semibold text-sage">Safe to spend</span>
    <Badge variant="green">On track</Badge>
  </div>
  <div className="mt-2 text-3xl font-bold text-brand-green">$1,240</div>
  <Button variant="primary" size="md" className="mt-4">Adjust budget</Button>
</Card>
```

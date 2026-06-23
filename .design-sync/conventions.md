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

**Component props** (14 components in 6 sections — Actions, Forms, Display,
Overlays, Loading, Marketing; see each `<Name>.d.ts` for the full contract):

*Actions* —
- `Button` — `variant` `primary|accent|secondary|ghost|light`, `size` `sm|md|lg`,
  optional `href` (renders an anchor), `loading` (spinner + disabled),
  `fullWidth`, `leadingIcon`. **Prefer `Button` over a styled `<button>`** —
  including submit buttons (use `loading` for the in-flight state).
  Per BRAND.md (Evergreen = Primary, Gold = Accent/payoff):
  **`primary` = EVERGREEN** — the default app/portal/form action button (Save,
  Continue, Connect…); **`accent` = GOLD** — the marketing "payoff" CTA.
  `secondary` = green outline, `neutral` = low-emphasis utility (Cancel/Copy),
  `destructive` = red danger fill (Delete), `ghost` = green text,
  `light` = white outline on dark.
- `IconButton` — labelled icon-only control (dismiss/close/menu); `label`
  (required aria), `variant` `ghost|neutral|destructive`, `size` `sm|md`.
- `TextLink` — branded inline link (evergreen → gold); `href`, `external`,
  `underline`. Use instead of a raw `<a className="text-brand-green …">`.
- `ThemeToggle` — segmented light/dark/system switch; optional `className`.

*Forms* (Input/Select/Textarea/MoneyInput support `label` / `hint` / `error`) —
- `Input` — text field; `label`, `hint`, `error`, plus native input props.
- `MoneyInput` — **money** (integer **cents**); `valueCents` + `onChangeCents`,
  `$` adornment. Always use this for currency, never a raw numeric field.
- `Select` — native select; pass `<option>`s as `children`.
- `Textarea` — multi-line field; `rows` (default 4).
- `Checkbox` — `label` (required), optional `description`.
- `Switch` — controlled on/off toggle (`checked` + `onCheckedChange`).
- `RadioGroup` — single choice, compact list (`options: {value,label,description?}[]`).
- `RadioCards` — single choice as selectable **cards** (method/plan pickers);
  `options: {value,title,description?,icon?}[]`, `columns` 1–3.

*Display* —
- `Heading` — page/section title on the brand type scale; `level` 1–4, `as`
  override. Use instead of ad-hoc `text-2xl font-bold`.
- `Stat` — labeled metric (label + big value + `hint`); `tone`
  `default|brand|success|warning|danger`, `size`. For dashboard/report numbers
  (they're data, not headings); value is pre-formatted.
- `Badge` — `variant` `green|gold|default`.
- `Card` — surface wrapper; `bordered` (the app's standard hairline border),
  `shadow` (default on); pass padding via `className` (`p-6`). Use instead of a
  hand-rolled `bg-white dark:bg-ink-800 rounded-2xl` div.
- `Avatar` — `name` (required; initials fallback), optional `src`, `size`.
- `Accordion` — `items: { question, answer }[]` (one open at a time).

*Feedback* —
- `Alert` — inline callout; `variant` `info|success|warning|danger`, optional
  `title`, `onDismiss`. **The one way to show status messages** — never a
  hand-tinted `bg-rose-50` box; status color resolves through the brand
  `danger`/`warning`/`success` tokens.
- `EmptyState` — "nothing here yet" placeholder (`icon`, `title`,
  `description`, `action`). For loaded-but-empty sections (not loading).
- `ProgressBar` — track + fill (`value`, `max`); brand-green fill, or
  `fillStyle` for data/category colors. Use for budget/goal/pace progress.

*Overlays* —
- `Dialog` — centered modal; `open`, `onClose`, `title`, `footer`, `size`.
  Portals + backdrop + Escape/outside close + scroll lock. Use instead of a
  hand-built `fixed inset-0` overlay.
- `HelpHint` — inline click-to-open popover; `children` is the explanation.
- `Tooltip` — hover/focus tooltip; `content` string, `side`, wraps `children`.

*Marketing* —
- `SectionHeading` — `title`, `eyebrow`, `subtitle`, `align` `left|center`,
  `goldAccent`.
- `PageHero` — full-bleed hero on a deep-evergreen band; `headline`, `eyebrow`,
  `subtitle`, `ctas: { label, href, variant }[]`, optional `imageSlot`.

*Loading* —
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

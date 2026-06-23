# Design System — the one UI standard

This is the standard for Make It Compound's UI. The **vocabulary** is the set of
components in `components/ui/` (web) / `mobile/components/ui/` (mobile), built on
the brand tokens in `packages/shared/brand.ts`. They're synced to **Claude
Design** (claude.ai/design) so designs are made of the real, shippable parts.

**Rule of thumb:** if a piece of UI is part of the *common vocabulary* (a button,
field, callout, heading, card, badge, overlay), use the DS component. Build
*domain* and *data* UI by composing those components — don't re-style raw
elements.

## The vocabulary (web `components/ui/`)

| Need | Component |
|---|---|
| Action button | `Button` (`primary`=evergreen action · `accent`=gold marketing CTA · `secondary` outline · `neutral` utility · `destructive` danger · `ghost` · `light`); `loading`, `fullWidth`, `href`) |
| Icon-only button | `IconButton` (`label` required; `ghost`/`neutral`/`destructive`) |
| Text field | `Input` · multi-line `Textarea` · money `MoneyInput` (integer cents) · `Select` |
| Choice | `Checkbox` · `Switch` (on/off) · `RadioGroup` (list) · `RadioCards` (cards) |
| Status message | `Alert` (`info`/`success`/`warning`/`danger`) — **never a hand-tinted box** |
| Heading | `Heading` (`level` 1–4) — **never ad-hoc `text-2xl font-bold`** |
| Surface / label | `Card` · `Badge` · `Avatar` · `SectionHeading` (marketing) |
| Overlay | `Dialog` (modal) · `Tooltip` · `HelpHint` |
| Loading | `Skeleton` family (never a spinner except inside a `Button`) |

## Token rules (enforced)

- **Colors come from brand tokens**, never hardcoded hex. `bg-brand-green`,
  `text-danger`, `bg-success-soft`, the `ink-*` dark scale, etc. — defined in
  `app/globals.css` `@theme` / `lib/brand.ts` (canonical `packages/shared/brand.ts`).
  Lint-enforced: **`#rrggbb` in a `className` fails the build** (`eslint.config.mjs`).
- **Status color = one meaning everywhere:** `danger`/`warning`/`success`
  (+ `-soft` surfaces). Surface them via `Alert`/`Badge`, not raw `rose-/amber-`.
- **Buttons:** evergreen = app action (`primary`), gold = marketing payoff
  (`accent`) — per `logo/BRAND.md` (Evergreen = Primary, Gold = Accent/payoff).
- **Money** is integer cents end-to-end → `MoneyInput` / `CurrencyDisplay`.

## Sanctioned bespoke (NOT drift — leave these raw)

A single component standard intentionally stops here; forcing these into DS
components would lose information or flexibility:

- **Data viz** — chart/series colors (recharts, Sankey, sparklines, pace bars).
  Inline `style={{}}` hex is allowed here; that's why the lint rule only bans hex
  in `className`.
- **Domain color palettes** — the Plan Ahead three-bucket palette (teal/amber/
  coral), custom-method ramps, interest-kind colors. These are *data* colors;
  CLAUDE.md forbids reusing the three-bucket palette elsewhere.
- **Domain cards** — dashboard feature cards with bespoke layouts. Compose them
  *from* DS atoms (Card, Badge, Button, Skeleton); their composition is unique.
- **Special inputs** — OTP/recovery-code cells, date/range pickers.
- **Marketing hero compositions** and the always-dark footer.

When in doubt: if it's a *message, control, or heading*, it's DS. If it's a
*chart, domain card, or category color*, it's allowed bespoke.

## Keeping it one standard (current + future)

1. **DS components** are the only sanctioned way to build the vocabulary; new
   ones are added to `components/ui/` and synced to Claude Design.
2. **ESLint gate** (`eslint.config.mjs`): no hardcoded hex in `className`
   (extensible to "no raw brand-filled `<button>`" once the last edge cases clear).
3. **Claude Design** is the living catalog — the design agent only builds with
   the real components, so new screens start on-standard.
4. **PR checklist:** no raw `<button>`/`<input>`/`<select>` with brand styling in
   feature code; no `text-2xl font-bold` heading (use `Heading`); no hand-tinted
   status box (use `Alert`); money via `MoneyInput`; colors via tokens.
5. **Web ↔ mobile parity** — the mobile DS mirrors this vocabulary; see
   `mobile/docs/design-system-reference.md`.

## Adoption status (2026-06-23)

Form controls, action buttons, status callouts, and brand-filled buttons are
standardized across auth / settings / app / budget / coach / marketing. Pending
mechanical sweeps (lower-risk, do as touched): ad-hoc headings → `Heading`,
remaining money fields → `MoneyInput`, manual radio-card pickers → `RadioCards`.

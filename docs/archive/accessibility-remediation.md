# Accessibility Remediation — WCAG 2.1 AA Pass (2026-06-09, follow-ups closed 2026-06-10)

> **ARCHIVED — completed remediation log (2026-06-09/10, closed 2026-06-10).** All items resolved. Kept for provenance only; for current accessibility conventions see `docs/design-system.md`.

Audit + remediation pass over the component and page tree against the WCAG
2.1 AA checklist. The codebase had clearly received earlier accessibility
attention — most checklist items were already satisfied — so this pass
verified each category, fixed the violations that remained, and recorded the
items that need a rendered-browser audit to close fully.

## Already compliant (verified, no change needed)

- **Skip navigation** — "Skip to main content" links exist in `app/layout.tsx`
  and `app/(main)/layout.tsx`, covering every route group.
- **Progress bars** — budget/score/goal progress UI already uses
  `role="progressbar"` + `aria-valuenow/min/max` (7 components verified:
  `BudgetHealthScore`, `BudgetEditor`, `GoalsDebtsManager`, `ClientView`,
  onboarding wizard, coach insights, share page).
- **Email inputs** — every email field uses `type="email"` +
  `autoComplete="email"` (auth, invites, household invite, coach apply).
- **`div`/`span` onClick** — only one instance in the tree
  (`ShareReportButton`'s modal backdrop). It's the standard
  backdrop-dismiss pattern with a real `<button>` Close + Escape handler +
  `role="dialog" aria-modal` — not a violation; left as is.
- **Form labels & error wiring** — sampled forms (accounts, goals/debts,
  settings, onboarding, transactions, invites) consistently use
  `htmlFor`/`id` pairs or `aria-label`, `aria-describedby` pointing at error
  elements, `aria-invalid`, `role="alert"` on errors, and
  `aria-required`/`required`.
- **Route-change announcements** — Next.js App Router's built-in route
  announcer handles focus/announcement on client navigation.
- **Icon-only buttons** — sampled close/icon buttons carry `aria-label`
  (e.g. ShareReportButton Close, header/nav controls); decorative SVGs are
  `aria-hidden="true"`.

## Fixed in this pass

### Currency inputs: `type="number"` → `type="text" inputMode="decimal"`

`type="number"` has browser-specific issues for currency (spinner arrows,
scroll-to-increment accidents, locale decimal handling, silent value
clearing on invalid input). All **19 portal currency inputs** were converted
to `type="text" inputMode="decimal"` (numeric keypad on mobile, no spinners,
string value preserved — all of these fields already parsed via
`parseFloat(e.target.value)` and are server-validated, so behavior is
unchanged):

- `app/(app)/app/budget/` — `InlineAmount`, `AddBudgetRow`,
  `CoverFromCategoryModal`, `CategoryTargetsPanel`, `PayPeriodCard`
- `app/(app)/app/transactions/` — `TransactionRow` (split amounts),
  `TransactionList` (add-transaction amount)
- `app/(app)/app/accounts/AccountsManager.tsx` — current + available balance
- `app/(app)/app/goals/GoalsDebtsManager.tsx` — goal target/current, debt
  balance/original/min-payment, goal contribution, debt payment (7 inputs)
- `app/(app)/app/settings/SettingsForm.tsx` — currency field component
- `app/(app)/app/onboarding/OnboardingWizard.tsx` — monthly income
- `app/(app)/app/subscriptions/SubscriptionsClient.tsx` — expected amount
- `components/app/LedgerHistory.tsx` — edit amount
- `components/coach/GoalProposalsPanel.tsx` — goal target (+ added missing
  `aria-label`, since its only label was the placeholder)

Redundant `min`/`max`/`step` attributes (no effect on `type="text"`) were
removed; range validation continues to live in the existing client `commit`
handlers and server-side Zod schemas.

Also fixed: the cancellation-flow dialogs added in the same change
(`CancelSubscriptionFlow`, `CancelCoachPlanFlow`) were built to the checklist
from the start — `role="dialog" aria-modal`, labelled by their heading, focus
moved in on open and restored to the opener on close, Escape closes,
fieldset/legend on radio groups, `min-h-11` (44 px) touch targets.

### Intentionally NOT converted (not currency)

- Household-size fields (`SettingsForm`, `OnboardingWizard`, admin
  `InviteForm`) — integer counts; `type="number"` is appropriate.
- APR (%) field in `GoalsDebtsManager` — percentage, not currency.
- Recharts `<XAxis type="number">` in `SpendingCharts` — chart prop, not an
  input.

### Follow-ups closed 2026-06-10

**Marketing calculators converted.** The shared numeric field components in
`DebtPayoffCalculator` (`InputField` + extra-payment input),
`LoanCalculators` (`Field`), and `RentVsBuyCalculator` (`NumberField`) are
now `type="text" inputMode="decimal"`. All three parse via a comma-stripping
`parseNum`/`parseFloat` with NaN→0 fallback; `RentVsBuyCalculator`'s state
was switched from numbers to strings (parsing at the `project()` boundary)
so partial entries like "3." aren't eaten while typing. Inputs whose visible
labels are `md:hidden` on desktop or not programmatically associated
(`InputField`, `Field`, the extra-payment input) gained `aria-label`s.

**One missed portal currency input converted.** `ForecastClient`'s planned-
event amount field (the add-event modal) was still `type="number"`; its
submit handler already NaN-guards (`!cents`).

**Focus traps implemented across all modals** (the rendered-browser caveat
below is now only contrast + touch targets). New shared hook
[lib/hooks/useFocusTrap.ts](../../lib/hooks/useFocusTrap.ts) — Tab/Shift+Tab
wrap inside the dialog, Escape closes (when wired), focus moves in on open
(without overriding dialogs that set their own initial focus) and restores
to the opener on close. Wired into: `CoverFromCategoryModal`,
`PlanEventModal` (ForecastClient), AccountsManager's removed-accounts dialog
(trap only — no Escape close; the keep/delete choice must be explicit),
`CancelSubscriptionFlow` + `CancelCoachPlanFlow` (replacing their bare
`dialogRef` + overlay Escape handler), SessionsPanel's sign-out-everywhere
confirm (also gained `aria-labelledby`), MfaPanel's regenerate-codes confirm,
`ShareReportButton`'s ShareModal, `HealthScoreModal` (BudgetHealthScore), and
`InsightModal` (SpendingInsightCard). Already-complete hand-rolled traps left
as is: PortalSidebar's mobile drawer, MfaPanel's replace-authenticator
dialog, CsvImport. `NotificationsBell` is a non-modal popover (no
`aria-modal`) — intentionally not trapped.

**Bug found during the sweep:** MfaPanel's replace-authenticator dialog and
CsvImport's dialog had `aria-hidden="true"` on the backdrop wrapper that
*contains* the `role="dialog"` element, hiding the whole dialog from screen
readers. Removed.

Mobile parity: no impact — all of this is web-only keyboard/DOM semantics
(React Native has no Tab focus model; the calculators are marketing-site
only).

## Known caveat from the conversion

`AccountsManager` current-balance accepts negative values ("use negative for
credit balances owed"). `inputMode="decimal"` keyboards on iOS may not show a
minus key. Mitigation options if this surfaces in feedback: a sign toggle
button, or `inputMode="text"` for that one field.

## Rendered-browser audit (closed 2026-06-10)

Run with axe-core 4.10 (WCAG 2.0/2.1 A+AA rules) against deployed dev, both
themes, on: `/coach`, `/coach/clients`, `/coach/clients/[id]`,
`/coach/settings`, `/app`, `/app/budget`, `/app/transactions`, `/login`,
`/pricing`, and the three calculator pages. Plus a 390px-wide touch-target
sweep of `/app/transactions` + `/app/budget`. Everything found was fixed:

**Token-level:** `--color-brand-gold` lightened `#EF9F27` → `#F2A93C`
(4.70:1 on brand-green vs 4.32:1) in `app/globals.css`, mirrored to
`mobile/tailwind.config.js` + `mobile/constants/colors.ts`. This fixes every
gold-on-green eyebrow/link/logo in one move. (Emails in `lib/email.ts`, the
OG-image/PDF scripts, and `public/cf-error-5xx.html` still hardcode the old
hex — cosmetic, not WCAG surfaces.) Gold on light backgrounds can never
pass, so light-background gold text became `text-amber-700
dark:text-brand-gold` (PageHeader eyebrow, sidebar coach-nav/zone-switcher
active states, pricing eyebrow, CoverFromCategoryModal eyebrow).

**Dark mode:** `text-brand-green` (#085041) is 1.5–2.1:1 on dark
surfaces — added `dark:text-emerald-400` to the sidebar logo/bottom-nav
active state, coach code chips, "Invite a client" link, settings tab,
budget income amounts, PayPeriodCard expected amount, "+ Add target",
sinking-fund pace line, and the (app)/(coach) error boundaries (whose
heading was 1.15:1).

**Gray ramps:** small `text-gray-400` body/label text (2.4–2.6:1) →
`gray-500` (white bg) or `gray-600` (tinted cards) across sidebar
disclaimer, auth-layout/not-found footers, login footer, calculator
labels/affixes/captions, ClientsTable header (dark), budget hint.
`opacity-70` spans inside emerald/rose badges and filter-pill counts →
full-opacity. `white/60`→`white/75`, `white/70`→`white/80` on the coach
welcome card; `amber-600`/`brand-green/60` captions → `700`//`80`.

**Names:** `aria-label` added to the budget month picker, transactions
month filter, split-row category selects, and CSV-review category selects
(axe `select-name`).

**Touch targets (WCAG 2.2 2.5.8 ≥24px):** HelpHint's "?" trigger now has a
24px hit area around the 16px circle; sidebar "Sign out" got vertical
padding. Theme-toggle segments (26px) already pass 2.5.8; dense transaction
rows had no sub-24px controls. Strict 44px (AAA 2.5.5) is not enforced.

**Real bug found by the audit (not a11y):** `/coach/clients/[id]` failed
with `D1_ERROR: too many SQL variables` for any client with 100+ recent
transactions — ClientView chunked its splits `IN` query at 500 ids, but D1
caps bound parameters at 100/query. Chunks reduced to 90 (and the category
name lookup chunked too).

**Second wave (after the D1 fix let the client view render):** the coach
zone had never had a dark-mode contrast pass — a scripted sweep added
`dark:text-gray-400` to ~130 unguarded `text-gray-400/500` text classes
across `components/coach/*` and all `app/(coach)` pages; status colors
gained dark variants (`rose-600`/`emerald-600`/`amber-600` →
`dark:*-400`, with light-mode emerald/amber bumped to `700` where small);
`bg-stone-100 text-gray-500` badge chips → `text-gray-600` + dark chip
colors; coach `View →`/Nudge/Refresh/back links got
`dark:text-emerald-400` / `text-amber-700 dark:text-brand-gold`.
SessionBriefCard's `role="button"` header wrapping real buttons
(axe `nested-interactive`) was demoted to a mouse-only target with the
chevron as the accessible toggle. Login's Terms/Privacy links gained
underlines (axe `link-in-text-block`). Note for future scans: marketing
routes are edge-cached — verify fixes with a cache-busting query param.

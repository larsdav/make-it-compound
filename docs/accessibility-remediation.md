# Accessibility Remediation — WCAG 2.1 AA Pass (2026-06-09, follow-ups closed 2026-06-10)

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
[lib/hooks/useFocusTrap.ts](../lib/hooks/useFocusTrap.ts) — Tab/Shift+Tab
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

## Needs a rendered-browser audit to close (follow-ups)

These checklist items can't be conclusively verified by static inspection and
should get a pass with axe/Lighthouse against a running build:

1. **Color contrast** — token-level grep found no obvious
   `text-gray-400`-on-white body text (gray-400 is used for `$` prefixes and
   placeholders, mostly `aria-hidden`), but computed contrast across both
   themes (dark mode especially) needs axe.
2. ~~**Focus traps in every modal**~~ — **closed 2026-06-10**: every modal now
   contains Tab (shared `useFocusTrap` hook or pre-existing hand-rolled trap;
   see "Follow-ups closed" above). A browser pass remains useful as
   regression verification but no known gap is outstanding.
3. **44×44 touch targets** — spot-checked icon buttons look adequate, but a
   device-width sweep of dense rows (transaction list actions) is pending.
4. Suggested command: `npx playwright test --project=visual` plus an
   axe-core scan of `/app`, `/app/budget`, `/app/transactions`,
   `/coach/clients/[id]`.

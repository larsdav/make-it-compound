# Accessibility Remediation — WCAG 2.1 AA Pass (2026-06-09)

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
- Marketing calculators (`DebtPayoffCalculator`, `RentVsBuyCalculator`,
  `LoanCalculators`) — shared numeric `Field` components serving mixed
  currency/percent/years inputs; converting the shared component changes all
  of them at once. Flagged as follow-up (low risk to do, but should be done
  with the calculators' parse paths in front of you).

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
2. **Focus traps in every modal** — the dialogs sampled handle Escape +
   initial focus + restore; a full Tab-cycle containment check across all
   modals (e.g. `CoverFromCategoryModal`, share modal) needs a browser.
3. **44×44 touch targets** — spot-checked icon buttons look adequate, but a
   device-width sweep of dense rows (transaction list actions) is pending.
4. Suggested command: `npx playwright test --project=visual` plus an
   axe-core scan of `/app`, `/app/budget`, `/app/transactions`,
   `/coach/clients/[id]`.

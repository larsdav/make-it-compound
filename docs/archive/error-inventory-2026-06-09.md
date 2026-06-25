# User-Facing Error Inventory — 2026-06-09

> **ARCHIVED — point-in-time inventory (2026-06-09).** This was a snapshot of error-message constants; it predates the Paddle migration and several sprints, so it is no longer complete. The authoritative, current source of user-facing error copy is **`lib/errors/messages.ts`** (web) and `mobile/lib/errors/messages.ts` (mobile). Use those, not this list.

Audit of user-facing error states, performed alongside the introduction of
[lib/errors/messages.ts](../../lib/errors/messages.ts) (central typed constants —
the rewrite standard is documented in that file's header: *what happened →
what it means → what to do*).

**Scope note:** this sweep covered the priority surfaces (auth/magic link,
Plaid, Stripe, coach workspace, onboarding, budget/transaction actions) plus a
repo-wide grep for raw `err.message` returned to users. Remaining `/api/*`
routes already go through `apiError()` / `toUserMessage()` and inherit the
centralized copy.

## Status legend
- ✅ **fixed in this change** — now uses a constant from `lib/errors/messages.ts`
- 👍 **already good** — message met the standard; left as-is (some moved to constants)
- 📋 **noted** — acceptable today; candidate for a later pass

## Priority states (from the audit brief)

| State | Where | Before | Status |
|---|---|---|---|
| Plaid `ITEM_LOGIN_REQUIRED` | `lib/plaid.ts` USER_MESSAGES, `components/portal/ReauthBanner.tsx`, webhook handler + `plaid_reauth_required` notification | Re-auth banner with reconnect CTA + in-app/email notification already exist | 👍 already good — banner, notification and email all fire |
| Plaid `ITEM_ERROR` / unknown | `lib/plaid.ts` `DEFAULT_USER_MESSAGE` | "A banking connection error occurred. Please try again or contact support." | 👍 no raw code shown; classifier maps every known code to plain English |
| Stripe `invoice.payment_failed` | webhook → `sendPaymentFailedEmail` + `past_due` status on billing page | Email already explains the failure + fix | 👍 plus new `subscription_payment_failed` analytics event; `BILLING_ERRORS.paymentFailed` constant added for UI surfaces |
| Magic link expired/invalid | `app/(auth)/login/page.tsx` | Already excellent per-cause copy with the resend form directly below | ✅ moved to `AUTH_LINK_ERRORS` constants |
| 500s shown to user | `toUserMessage()` in `lib/errors.ts`, `apiError()` | Never leaked stack traces | ✅ copy now sourced from `GENERIC_ERRORS` |
| Inline form validation | onboarding wizard, `lib/form-validation.ts` | Already inline, per-field, aria-wired | 👍 already good |

## Raw-error leaks found and fixed (user saw `err.message` or a code slug)

| File | Before | After |
|---|---|---|
| `lib/coach/session-notes.ts` (create/update/delete) | raw `err.message` / `"insert_failed"` | `COACH_ERRORS.noteSaveFailed` ("Your note couldn't be saved. Check your connection and try again — your draft is still here."), update/delete variants; raw error now goes to logs |
| `lib/coach/action-items.ts` (create/update) | raw `err.message` / `"insert_failed"` | `COACH_ERRORS.actionItemSaveFailed` / `actionItemUpdateFailed` |
| `lib/coach/messages.ts` (send) | raw `err.message` / `"insert_failed"` | `COACH_ERRORS.messageSendFailed` |
| `lib/coach/goal-proposals.ts` (create) | raw `err.message` | `COACH_ERRORS.proposalSaveFailed` |
| `lib/coach/applications.ts` (apply ×2, approve, reject) | `"Could not create account: <supabase err>"`, `"Account insert failed: <D1 err>"`, raw `err.message` | `COACH_ERRORS.applySaveFailed` / `approveFailed` / `rejectFailed`; detail logged server-side |
| `app/(coach)/coach/invite/actions.ts` | `"Invitation created but email failed: <resend err>"`, `"Resend failed: <err>"` | `COACH_ERRORS.inviteEmailFailed` — tells the coach the invite exists and to share the link directly |
| `app/(app)/_actions/coach.ts` (summary email) | `"Email send failed: <resend response body>"` | `APP_ERRORS.emailSendFailed`; response body logged |
| `app/(app)/app/bills/actions.ts` (×3) | raw `err.message` or `"Failed"` | `toUserMessage(err, APP_ERRORS.billSaveFailed)` |
| `app/(app)/app/coach-goal-proposals.actions.ts` | raw `err.message` | `COACH_ERRORS.goalCreateFailed` |
| `app/api/plaid/exchange/route.ts` (persist failure) | good copy, hardcoded | `APP_ERRORS.bankSaveFailed` constant |
| `app/(app)/app/onboarding/OnboardingWizard.tsx` (×3) | good copy, duplicated inline | `GENERIC_ERRORS.unreachable` constant |

## Already-good surfaces (verified, left in place)

- **Sign-in actions** (`app/(auth)/auth/sign-in/actions.ts`) — rate-limit copy
  surfaces the exact wait time; missing-user is masked for anti-enumeration;
  generic fallback otherwise. Severity: blocking; copy meets standard.
- **Plaid Link client** (`components/plaid/PlaidLinkButton.tsx`) — uses
  `classifyPlaidError().userMessage`; retry affordance present.
- **Auth callback/confirm** — failures classify to a stable code, redirect to
  /login which renders the constant + a correlation ref id.
- **Budget / transaction Server Actions** — all wrap failures in
  `toUserMessage()`; inline validation messages are specific ("Source category
  doesn't have enough budgeted.").
- **apiError() shape** — `{ error, code?, issues? }` everywhere on new routes;
  mobile relies on stable codes (unchanged by this audit).

## Noted for a later pass 📋

- 14 legacy `/api/*` routes still return bespoke shapes (tracked in
  ../codebase-audit-2026-06-09.md §1.4) — convert as touched.
- Mobile app (`apps/mobile/`) has its own error copy; aligning it with
  `lib/errors/messages.ts` wording is deferred (noted under web↔mobile parity —
  no contract/code change here, copy only).
- `lib/plaid.ts` USER_MESSAGES map stays in that file (it is already a typed
  constant map keyed by Plaid code; moving it would only churn imports).

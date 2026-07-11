# App Store Listing Copy — Compound (Material #8, plan B2 / WS-13)

> **Status: pre-submission copy.** The mobile app is built (full web parity)
> but **not yet in the App Store or Google Play** — do not quote store
> availability anywhere until WS-13 ships. Companion doc (screenshots list,
> privacy labels, review-prep notes): `mobile/docs/app-store-metadata.md` —
> keep the two in sync; this file is the marketing-approved copy of record.
>
> Voice: **consumer only.** Coaches are not the App Store audience. The coach
> connection appears solely as a consumer benefit. Consumer method name is
> "Three Buckets" — "Plan Ahead Method" never appears here (trademark rule).
> No pricing or purchase CTAs in-store: the app sells nothing in-app
> (store-safe/login-only billing), so the copy stays away from price and
> checkout language.

## Apple App Store

**App name** (24/30 chars): `Compound: Budget & Coach`

**Subtitle** (28/30 chars): `Budget smarter, with a coach`

**Keyword field** (97/100 chars — comma-separated, no spaces after commas, no
words repeated from name/subtitle):

```
money,expenses,tracker,spending,savings,envelope,bills,debt,net,worth,family,finance,planner,cash
```

**Promotional text** (139/170 chars — editable without review, use for
seasonal angles later):

```
Every dollar, building on the last. Connect your bank once, pick a budgeting style that fits, and always know exactly what's safe to spend.
```

**Full description** (~2,420 chars):

Compound is the budgeting app that doesn't leave you on your own. Connect your bank once and every transaction lands automatically, already sorted into categories you control — recategorize anything with a tap, and Compound learns from your corrections. At a glance, you always know exactly how much is safe to spend for the rest of the month. No spreadsheets, no manual entry, no math in the checkout line.

YOUR BUDGET, YOUR WAY
Most apps force one method on you. Compound has several built in — envelope budgeting with rollover, zero-based, 50/30/20, pay-yourself-first, or a simple Three Buckets plan — so you can pick the style you'll actually stick with, and switch later without losing your history.

SEE THE WHOLE PICTURE
One dashboard shows what came in, what went out, what you saved, and your net worth — including your home, car, and investments. Bills and subscriptions are detected automatically, so renewal surprises stop. A weekly health score with a plain-English summary tells you how the month is really going, and a cash-flow forecast shows what's ahead before it arrives.

GOALS AND DEBT, TRACKED FOR REAL
Set savings goals with targets and timelines. Point debts at a payoff strategy and log every payment. Watch progress build month over month — every dollar, building on the last.

BUDGET TOGETHER
Share one budget with your partner or household. Same numbers, same categories, same progress — one subscription covers the whole house.

A REAL PERSON IN YOUR CORNER (OPTIONAL)
Compound is a complete budgeting app on its own. But if you work with a financial coach — or want to find one in the built-in directory — you can connect them in one tap. Your coach sees your real numbers in read-only view (never your login, never able to change anything), messaging is built in, and you can revoke access anytime. Every access they make is visible to you.

SECURITY FIRST
Sign in with a magic link, add two-factor authentication, and unlock with Face ID. Bank connections run through Plaid, the same technology used by thousands of financial apps, so Compound never sees or stores your bank password. Sensitive data is encrypted at rest, and you can export or delete your data whenever you want.

Budgets fail when they depend on willpower alone. Compound pairs automatic tracking with real accountability, so the plan you make is a plan you keep. Connect your bank and make this the month it sticks.

**"What's new" template:**

```
• [User-visible change, one line, benefit first — e.g. "Bill calendar: see every due date for the next 12 weeks."]
• [Second change, if any]
• Bug fixes and performance improvements.

Something not working? Tell us at support@makeitcompound.com — a human reads every note.
```

(Version 1.0.0: "Welcome to Compound. Connect your bank, pick a budgeting
style that fits, and keep the same numbers with you everywhere.")

## Google Play variant

**App name:** `Compound: Budget & Coach`

**Short description** (79/80 chars):

```
Connect your bank, see what's safe to spend, and build money habits that stick.
```

**Full description:** reuse the iOS full description above with two edits —
"Face ID" → "fingerprint and face unlock", and plain text only (no markdown;
keep the ALL-CAPS section headers, they render as-is on Play).

## Notes for the submitter

- Category: Finance. Age rating: 4+. URLs: privacy
  `makeitcompound.com/privacy`, support `makeitcompound.com/contact`,
  marketing `makeitcompound.com`.
- Screenshot plan (10 shots + captions) and privacy-label answers live in
  `mobile/docs/app-store-metadata.md`; the capture script is in
  `screenshots/`.
- Claims audit (all shipped per `docs/competitive-matrix.md`): Plaid sync,
  AI categorization with manual correction, multiple budget methods, bills +
  subscription detection, goals/debt payoff, net worth incl. manual
  property/vehicle, household sharing, weekly health score, forecast, coach
  directory + read-only coach access + messaging + access transparency,
  magic-link auth, MFA, encryption at rest, export/delete.

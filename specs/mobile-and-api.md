# Mobile & API Surface

## Purpose

The native iOS/Android apps (Expo / React Native, `apps/mobile/`) consume the
same REST `/api/*` routes the web app uses, authenticated by bearer JWT. The web
app uses Server Actions (which mobile cannot call), so every mobile-relevant
action has a parallel REST mirror backed by the same shared SQL helper.

## Invariants

- **Web and mobile MUST stay in sync — parity is a hard rule.** Any change to web
  behavior MUST be made mobile-friendly and mirrored to `apps/mobile/` so the two
  clients never diverge. Concretely, in the SAME change:
  - A new/changed consumer Server Action gets its REST mirror created/updated (both
    call the same `lib/mutations/` helper).
  - A changed response shape updates `schemas/api/responses.ts` (both sides).
  - A new screen/field/flow on web gets a corresponding mobile implementation, OR an
    explicit deferral noted in `apps/mobile/README.md` — never a silent gap.
  - A web change is not "done" until its mobile impact is handled (mirrored or
    explicitly deferred). Same change, not later. This mirrors the docs/spec rule.
- **Mobile authenticates via `Authorization: Bearer <supabase-jwt>`**, verified
  through the JWKS path in `lib/auth/api-user.ts` (ES256 — NOT HS256). Web uses
  cookies. Both resolve to the same verified `user_id`.
- **Every consumer Server Action has a REST mirror, both calling the same
  `lib/mutations/` helper** — no duplicated SQL. The Server Action and the API
  route both `openWriteSession` + `flushBookmark`; cache invalidation +
  `revalidatePath` stay in the caller. See
  [database-and-migrations.md](database-and-migrations.md).
- **Cross-user safety on every mirror.** `WHERE user_id = ?` (or household-scoped
  `sharedResourceWhere`) is mandatory. No-row-matched returns **404** (not 403) and
  fires `detectUnauthorizedAccess`.
- **Shared response schemas are the single source of truth.**
  `schemas/api/responses.ts` defines response shapes; the server uses `satisfies`,
  the mobile app re-exports via `import type` (no Zod in the RN bundle). See memory
  `mobile-shared-response-schemas`.
- **Stable error codes are part of the contract.** e.g. budget cover returns
  `same_category | missing_from | missing_to | insufficient`; goal roundup returns
  `{ completed, newTotal }`. Mobile depends on these — never rename.
- **`apps/mobile/` is its own package** — excluded from the web tsconfig + jest
  scopes. Run its tests from inside the directory (`cd apps/mobile && npm test`).

## Mobile-only routes

| Route | Purpose |
|---|---|
| `GET  /api/mobile/boot` | Cold-start payload: user, profile, subscription, gate decision, unread count, server time |
| `GET  /api/mobile/dashboard` | One-round-trip home-screen aggregate (shape `mobileDashboardResponseSchema`): live-month totals (transfer-excluded, profile-timezone month boundaries — same math as the web dashboard hero), top-5 categories with spend+budget, 5 recent transactions, accounts with server-computed `health` (`healthy`/`stale` >24h/`reauth`), `hasCoach` |
| `GET  /api/mobile/version` | Soft/hard upgrade gate from KV `mobile:version:{ios,android}`; returns `{ minimum, latest, storeUrl, blocked, updateAvailable, message?, maintenance? }`. Public (pre-auth) |
| `GET  /api/coach/mine` | The caller's connected coach or `{ coach: null }` (shape `coachMineResponseSchema`; same first-name + last-initial privacy reduction as the directory) |
| `POST /api/analytics/event` | Client-emitted `track()` events (`{ event, metadata?, value? }`). Event name validated against an explicit CLIENT_EVENTS allowlist — billing/coach-approval funnel events stay server-emitted only; userId always from the bearer token; metadata stamped `surface: "mobile"`. Rate-limited 60/min/user |
| `POST /api/devices/register` | Upsert FCM/APNs token `{ platform, token, appVersion? }` |
| `POST /api/devices/unregister` | Idempotent delete by `{ token }` |

## Server Action ↔ REST mirror map

| Server Action (`app/(app)/_actions/*`, re-exported via the `app/(app)/actions.ts` barrel) | REST mirror |
|---|---|
| `createAccount` | `POST /api/accounts` |
| `renameAccount` / `updateAccount` | `PATCH /api/accounts/[id]` (name-only vs full body) |
| `deleteAccount` | `DELETE /api/accounts/[id]` |
| `updateTransactionCategory` / `updateTransactionNote` | `PATCH /api/transactions/[id]` |
| `createTransaction` | `POST /api/transactions` (income = negative cents) |
| `deleteTransaction` | `DELETE /api/transactions/[id]` (`is_manual=1` in WHERE) |
| `bulkUpdateTransactionCategory` | `POST /api/transactions/bulk` `{op:"categorize",ids,categoryId}` |
| `bulkDeleteTransactions` | `POST /api/transactions/bulk` `{op:"delete",ids}` |
| `createCategory` | `POST /api/categories` (`flowRole` sets the wealth-building tag; server forces `kind='transfer'` when set — lib/categories/flow-role) |
| `updateCategory` / `archiveCategory` | `PATCH /api/categories/[categoryId]` (`archived` field folds both; `flowRole` editable, same kind='transfer' enforcement) |
| `getBudgets` | `GET /api/budget?month=YYYY-MM-01` — household-scoped read (uses `sharedResourceWhere`; returns shared budget rows for all household members). Each row carries `rolloverCents` + server-computed `spentCents` (transfer-excluded, refunds netted, floored at 0, income categories 0 — the SAME envelope math as the web budget page and `lib/budget/threshold-alerts.ts`, so mobile rows can never disagree with web rows or push alerts) |
| `upsertBudgets` | `PUT /api/budget` — user-scoped write (`ON CONFLICT(user_id, category_id, month)`; deliberate simple path — each member owns their own budget rows) |
| `copyLastMonthBudget` | `POST /api/budget/copy-last-month` |
| `coverFromCategory` | `POST /api/budget/cover` (stable error codes) |
| `deleteBudget` | `DELETE /api/budget/[id]` |
| `applyRoundupToGoal` | `POST /api/goals/[goalId]/roundup` (clamps to target) |
| `upsertNetWorthSnapshot` | `POST /api/net-worth/snapshot` (month computed server-side) |
| `getPaySchedule` / `savePaySchedule` / `deletePaySchedule` | `GET` / `PUT` / `DELETE /api/pay-schedule` (shape `payScheduleResponseSchema`) |
| profile edit (settings) | `GET` / `PATCH /api/profile` — PATCH accepts `fullName`, household/income fields, `notificationPrefs`, and `preferredTimezone` (Intl-validated IANA zone; drives month boundaries + push quiet hours; busts the middleware profile cache). GET returns `preferredTimezone` |
| `sendClientMessage` / `markClientThreadRead` (client→coach chat) | `GET` / `POST` / `PATCH /api/coach/messages` — coach id resolved server-side from the active connection; shapes `coachMessagesResponseSchema` / `coachMessageSendResponseSchema`. Mobile screen: `apps/mobile/app/(app)/coach-messages.tsx`. |
| `sendCoachMessage` / `markCoachThreadRead` (coach→client chat) | `GET` / `POST` / `PATCH /api/coach/clients/[clientId]/messages` — `assertCoachAccess` gate; admin bypass can read but not send. (Coach-facing; no mobile coach client yet.) |

**Billing cancellation flow** is API-first (no Server Action — the web UI
calls the same routes mobile would): `POST /api/stripe/cancel` (`{reason,
details?}`), `POST /api/stripe/pause` (`{months:1|2|3}`), `POST
/api/stripe/resume`, `POST /api/coach/stripe/cancel` (`{reason, details?,
acknowledgeClients?}`, 409 `acknowledge_required` carries `activeClients`).
A native cancel/pause screen is **deferred** — mobile users manage billing on
the web settings page for now.

**Read-only card mirrors** (server-rendered web cards exposed as GET for the
mobile dashboard, no Server Action behind them):

| Web surface | REST mirror |
|---|---|
| `WealthBuildingCard` (dashboard, `getWealthBuildingTotals`) | `GET /api/wealth-building?months=` (shape `wealthBuildingSchema`; saving + investing `flow_role` rollup, household-scoped; client auto-hides when `totalCents<=0`) |
| `/app/reports` + `ReportsList` (monthly reports list/detail) | `GET /api/reports/monthly?limit=` (list, shape `monthlyReportsListResponseSchema`, each item carries `hasPdf`) · `GET /api/reports/monthly/[month]` (full report) · `GET /api/reports/monthly/[month]/pdf` (streams the cron-rendered PDF from R2; 404 if none). Mobile screen: `apps/mobile/app/(app)/reports.tsx`. |

## API conventions (all `/api/*`)

- Bearer or cookie auth → verified `user_id`. Zod-validated input. `{ error, code?,
  issues? }` error shape via `apiError()` for new routes (legacy migration
  incremental). No `SELECT *`, always `LIMIT`. See [security.md](security.md).
- Full route inventory lives under `app/api/`; [docs/api.md](../docs/api.md) is the
  human-readable index.

## Native push pipeline

See [notifications-and-realtime.md](notifications-and-realtime.md). Tokens →
`device_tokens` (migration 0018); dispatch via FCM HTTP v1
(`FCM_SERVICE_ACCOUNT_JSON`); dead-token pruning + type-based coalescing.

## Universal Links / App Links

- `public/.well-known/apple-app-site-association` — iOS. `[PLACEHOLDER:TEAMID]`
  must be replaced with the 10-char Team ID before release.
- `public/.well-known/assetlinks.json` — Android SHA-256 of the Play upload key.
- `next.config.ts` pins both to `Content-Type: application/json` + 1h cache (Apple
  silently drops the association on wrong MIME).

## Native client (`apps/mobile`)

Expo SDK 52 + RN 0.76 + `expo-router` + Supabase JS + `expo-notifications` +
`expo-secure-store` (refresh-token storage). EAS Build/Update/Submit preconfigured
in `apps/mobile/eas.json`. Uses the bundled design system (Inter font, theme
tokens, Card/Button/ListRow/StatStrip/ScreenHeader primitives — `TextInput`s need
explicit `fontFamily`). See memory `mobile-design-system`.

## Pre-launch checklist (mobile)

- [ ] Apply migration 0018 (`device_tokens`) to all D1 envs
- [ ] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker
- [ ] Fill iOS Team ID + Android SHA-256 in `public/.well-known/*`
- [ ] Set `mobile:version:ios` + `mobile:version:android` in KV
- [ ] Verify Universal Links via Apple's CDN validator
- [ ] Test push to a real device
- [ ] App Store Reader-exemption form filed (or StoreKit fallback ready)

## Implemented by

- `lib/auth/api-user.ts` — bearer/JWKS verification
- `lib/mutations/*` — shared SQL (one file per domain)
- `schemas/api/responses.ts` — shared response shapes
- `app/api/mobile/*`, `app/api/devices/*`, `app/api/**` — REST surface
- `apps/mobile/**` — RN client; `apps/mobile/README.md` — implemented vs deferred

## Tests

- Web: `__tests__/` route + mutation suites (jest)
- Mobile: `apps/mobile/__tests__` (jest-expo, run from inside the dir)

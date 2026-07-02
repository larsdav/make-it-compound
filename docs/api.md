# Compound JSON API

Stable JSON surface served by the main worker at `https://makeitcompound.com/api/*`.
Same auth boundary as the web app — designed so a mobile client (React
Native, Capacitor, etc.) calls the exact same URLs as the browser.

## Auth

Every protected endpoint resolves the caller via `getApiUser()` in this
priority order:

1. **`Authorization: Bearer <jwt>`** header — Supabase access token.
   Verified locally via ES256 + JWKS (both Supabase projects use asymmetric
   ES256 keys; there is no HS256 fallback and HS256 must not be used). No
   network round-trip. Use this for mobile / native clients.
2. **Session cookie** (`sb-<project>-auth-token`) — web app fallback.

Either path returns the same `{ id, email }` shape. If both are absent or
the Bearer token is invalid, the route returns `401 { error, code: "unauthorized" }`.

### Getting a Bearer token (mobile)

Use `@supabase/supabase-js` v2 with magic-link or password sign-in. The
`session.access_token` returned is the JWT to send. Refresh handling
(rotation, 1-hour expiry) is handled by the Supabase client SDK
automatically.

```ts
// React Native sample
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const { data, error } = await supabase.auth.signInWithOtp({ email });
// Once verified:
const { data: { session } } = await supabase.auth.getSession();
const accessToken = session?.access_token;

const res = await fetch("https://makeitcompound.com/api/profile", {
  headers: { Authorization: `Bearer ${accessToken}` },
});
```

## Error shape

All `/api/*` errors share this body:

```json
{ "error": "human-safe message", "code": "machine_slug", "issues": <zod_flat?> }
```

| HTTP | `code`         | Meaning |
|------|----------------|---------|
| 400  | `bad_request`  | Validation failure. `issues` carries Zod field details |
| 401  | `unauthorized` | Missing/invalid auth |
| 403  | `forbidden`    | Auth ok but caller lacks permission |
| 404  | `not_found`    | Resource missing OR not owned by caller (silent) |
| 429  | `rate_limited` | Try again after `Retry-After` |
| 500  | `server_error` | Unexpected failure — server logged |

## Endpoints

### Profile

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/profile`       | Current user's profile + notification prefs |
| PATCH  | `/api/profile`       | Update name / household / income / notification prefs |
| POST   | `/api/profile/avatar` | Multipart upload (file field `image`, max 8 MB) |
| DELETE | `/api/profile/avatar` | Remove avatar |

### Accounts

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/accounts` | List connected accounts with cached balances |
| POST   | `/api/plaid/link-token/create` | Get a one-time Link token for the Plaid SDK |
| POST   | `/api/plaid/exchange` | Exchange Plaid public_token after Link succeeds |
| POST   | `/api/plaid/refresh-balance` | On-demand balance refresh (rate-limited 5/min/IP, costs $0.12/call) |
| POST   | `/api/plaid/items/[itemId]/disconnect` | Disconnect a Plaid Item |

### Transactions

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/transactions` | Cursor-paginated list. Query: `limit`, `cursor`, `from`, `to`, `account_id`, `category_id`, `q` |
| GET    | `/api/transactions/[id]` | Single transaction |
| PATCH  | `/api/transactions/[id]` | Update `categoryId` and/or `notes` |
| POST   | `/api/app/transactions/search` | Vectorize semantic (similarity) search |
| GET    | `/api/transactions/export` | CSV/JSON export of full history |
| GET    | `/api/transactions/transfer-pairs` | Suggested transfer pairs awaiting review (≤25, newest first) |
| POST   | `/api/transactions/transfer-pairs` | Manually mark a transaction as a transfer: `{ txnId }` |
| POST   | `/api/transactions/transfer-pairs/[pairId]` | Resolve a pair: `{ action: "confirm" \| "reject" \| "unlink" }` |
| POST   | `/api/forecast/planned-events` | Create a planned cashflow event (409 `event_cap_reached` at 100) |
| DELETE | `/api/forecast/planned-events/[id]` | Delete a planned event (user- or household-owned) |

### Budget

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/budget?month=YYYY-MM-01` | Per-category budgets for a month |
| PUT    | `/api/budget` | Upsert a batch: `{ items: [{ categoryId, month, amountCents }] }` |

### Goals

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/goals` | List user's goals |
| POST   | `/api/goals` | Create |
| GET    | `/api/goals/[goalId]` | Read one |
| PATCH  | `/api/goals/[goalId]` | Update |
| DELETE | `/api/goals/[goalId]` | Remove |
| POST   | `/api/goals/[goalId]/contribute` | Add to current amount |

### Debts

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/debts` | List |
| POST   | `/api/debts` | Create |
| PATCH  | `/api/debts/[id]` | Update (partial) |
| DELETE | `/api/debts/[id]` | Remove |
| POST   | `/api/debts/[debtId]/pay` | Log a manual payment (non-linked debts only) |

### Categories

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/categories` | List (active by default; `?includeArchived=1` to include) |
| POST   | `/api/categories` | Create |
| PATCH  | `/api/categories/[categoryId]/tax-line` | Set the tax-line tag |

### Billing & subscription

| Method | Path | Purpose |
|---|---|---|
| POST   | `/api/billing/checkout` | Start a billing-provider (Paddle) checkout session for monthly/annual (or Plus tier) |
| POST   | `/api/billing/portal` | Open the billing Customer Portal |
| POST   | `/api/subscribe` | Public newsletter capture (re-enabled 2026-06-23; Turnstile + rate-limited) |
| POST   | `/api/account/delete` | Schedule account deletion (7-day grace) |
| POST   | `/api/account/cancel-deletion` | Cancel during grace |

### Reports + insights

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/reports/monthly` | List available monthly reports (each item flags `hasPdf`) |
| GET    | `/api/reports/monthly/[month]` | One month's report |
| GET    | `/api/reports/monthly/[month]/pdf` | Download that month's rendered PDF (404 if none) |
| GET    | `/api/insights/latest` | This week's AI insight |
| DELETE | `/api/insights/latest` | Dismiss it |
| GET    | `/api/wins/latest` | This week's win card |

### Coach platform (coach role only)

| Method | Path | Purpose |
|---|---|---|
| POST   | `/api/coach/connect` | Customer enters a `MIC-XXXXXX` code |
| POST   | `/api/coach/disconnect` | Customer removes coach |
| GET    | `/api/coach/clients/[clientId]/session-brief` | Coach view of one client |

## Conventions

- **Money** is always cents (`integer`). Never floats. Client converts for display.
- **APR / interest rates** are basis points (1 bp = 0.01%).
- **Dates** are ISO 8601 (`YYYY-MM-DD` for calendar dates, full ISO timestamp for datetimes).
- **IDs** are UUID v4.
- **Pagination**: cursor-based on `<date>|<id>`. Pass the previous response's `nextCursor` as `?cursor=...`. `null` cursor = no more pages.
- **Casing**: response keys are `camelCase`. Don't expose D1's `snake_case` column names.
- **Mutations** return either the updated resource (PATCH) or `{ id }` (POST create) or `{ ok: true }` (DELETE / bulk PUT).

## What's still Server-Action-only (not in the JSON API yet)

These will need API equivalents before a mobile client can drive a full session:

- Onboarding wizard steps (`/api/onboarding/*` partial — sync-status + first-insight exist; the wizard's "save answers" + advance-step paths are Server Actions only)
- Plaid Link initiate flow (works via `/api/plaid/link-token/create` + the official Plaid mobile SDK — no app-side change needed for mobile)
- Settings sub-pages (categories archive, auto-categorization rules) — read-only API exists for categories, write paths for rules/archive still need API routes

Adding any of these is mechanical: copy the Server Action body into a new `app/api/<resource>/route.ts`, swap `revalidatePath` calls for nothing (mobile doesn't have a router cache to invalidate), wrap in `apiError`/`unauthorized` helpers.

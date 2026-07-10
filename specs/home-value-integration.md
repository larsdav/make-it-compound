# Home-Value (AVM) Integration

**Status:** complete — backend (provider layer, data model, REST surface,
monthly refresh cron, cost monitoring), web UI (accounts manager), and mobile
parity (REST methods + accounts-screen section). The optional per-household
link cap is the one tracked follow-up (see §Open items). Ships **dark** behind
`HOME_VALUE_ENABLED` (off by default).

Behavioral contract for letting a user attach a real address to a manual
**property** account and have its value auto-estimated by an AVM (automated
valuation model) provider, feeding the existing net-worth rollup.

Related specs: [budgets-goals-debts.md](budgets-goals-debts.md) (net worth),
[transactions-and-categorization.md](transactions-and-categorization.md)
(`isAssetAccount`), [security.md](security.md) (encryption).

## Why not Zillow

Zillow retired its self-serve public API (2021). The gated Zestimate API's terms
**forbid storing values** (so no monthly history) and **mandate Zillow branding**
next to every figure — incompatible with an embedded, monthly-refreshed
net-worth widget. **RentCast** is the first provider: self-serve key, free tier
(50 calls/mo) with paid plans above, permits caching/retention, no branding
mandate. The provider is abstracted
([lib/home-value](../lib/home-value)) so ATTOM — or Zillow, if its terms ever
permit — is a drop-in `providers/*.ts` file, not a feature rewrite. (Mirrors the
`getBillingProvider()` abstraction.)

## Invariants (MUST / MUST NOT)

- **The provider is abstracted; call sites use `getHomeValueProvider()`** — never
  a concrete provider. An unknown `HOME_VALUE_PROVIDER` **throws** (fail loud,
  never silently value from an unintended source).
- **The feature gate is separate from the provider.** `isHomeValueEnabled()`
  (`HOME_VALUE_ENABLED`, off by default) gates every route + the cron; routes
  return **404** when off (anti-enumeration).
- **Automatic valuation is a Compound Plus feature (2026-06-24).** On TOP of
  `HOME_VALUE_ENABLED`, every provider-cost path checks `isPlusTier`: the
  estimate/add/link/refresh Server Actions return a Plus message, the REST routes
  (`/api/home-value/estimate`, `/api/accounts/[id]/home-value` POST,
  `…/home-value/sync`) return **402 `plus_required`**, and `runHomeValueRefresh`
  skips non-Plus owners (`skippedNonPlus`). A base user still creates a property
  account with a MANUAL value for free; `HomeValuePanel` / `AddHomeForm` show a
  "Plus"-badged paywall on the auto-track affordance. Settings toggle + detach
  (no provider cost) are NOT gated, so a downgraded user can still turn auto-sync
  off. See [subscriptions-and-billing.md](subscriptions-and-billing.md) §Plan tiers.
- **Only manual property accounts are eligible** — `is_manual = 1 AND
  type = 'other' AND subtype = 'property'`, owner-scoped. Enforced in every
  mutation helper's WHERE clause; a Plaid-linked or non-property account can
  never gain a home-value link.
- **The address is PII → stored encrypted** (`home_value_address` domain,
  [lib/encryption.ts](../lib/encryption.ts)). Never store the raw address. The
  domain is deliberately NON-sensitive (decrypt failure degrades — hides the
  address — rather than throwing mid net-worth read). This now holds across ALL
  read paths (2026-07-08): `dbGetHomeValueAddress`
  ([lib/mutations/home-value.ts](../lib/mutations/home-value.ts)) AND the
  accounts-list display helpers (`safeAddress` in
  [app/api/accounts/route.ts](../app/api/accounts/route.ts) +
  [app/(app)/app/accounts/page.tsx](../app/(app)/app/accounts/page.tsx)) guard
  with `isEncrypted()` and return `null` instead of leaking `enc:v1:…`
  ciphertext. The `isEncrypted()` check (not a try/catch) is what hides it — this
  domain's `decrypt()` returns the ciphertext unchanged on a bad key rather than
  throwing.
- **The address is a plain, always-editable property attribute** (2026-06-25
  report: a manually-valued home had NO way to edit its address). It lives in
  the same `home_value_address_encrypted` column whether or not the AVM link is
  active, and is editable on the property **edit form** (web `PROPERTY_EDIT_CONFIG`
  `showAddressFields` → `address` field; mobile property edit sheet) and the
  manual **add-a-home** path — independent of the AVM feature flag and Plus tier
  (no provider call). It flows through `createAccount`/`updateAccount` (+ the
  REST `POST`/`PATCH /api/accounts`) as `addressEncrypted` in `AccountData`:
  `undefined` leaves the column untouched (non-property edits never clobber it),
  a blank clears it (null). The accounts list (web page + `GET /api/accounts`,
  shared `accountSchema.address`) returns it decrypted so the edit form prefills.
  The AVM **link/Change-address** flow still overwrites it with the structured
  address it estimates from (below); that form **prefills `line1` with the
  stored address** (city/state/zip blank — the provider accepts a full address
  in `line1`, the same shape the monthly refresh re-sends) so "Change address"
  and first-time tracking open with what's on file instead of blank.
- **A manual override is never silently clobbered.** When
  `home_value_is_manual_override = 1`, the refresh records a new estimate row
  for history but **MUST NOT** write the balance. AVMs are frequently disputed;
  the user's hand-entered value stands until they clear the override.
- **`home_value_estimates` is append-only** — the valuation trail. Never UPDATE
  or DELETE a row (RentCast's terms permit retention; this is the history Zillow
  forbids).
- **All money is integer cents.** `confidence` is 0..1 when the provider supplies
  one (RentCast does not — it returns a range; `confidence` is NULL and the UI
  shows the range instead).
- **Net worth is unchanged.** The estimate updates `accounts.current_balance_cents`,
  which already flows into net-worth assets via `isAssetAccount`. **Illiquid
  assets (property/vehicle) MUST NOT enter liquid/FI / 4%-rule math** — that gate
  is unchanged (see budgets-goals-debts.md).

## Data model (migration 0106, compound-core)

`accounts` (additive, nullable/defaulted — step-0-migrate safe):
- `home_value_address_encrypted`, `home_value_provider`, `home_value_provider_ref`,
  `home_value_auto_sync` (default 0), `home_value_is_manual_override` (default 0),
  `home_value_last_synced_at`.
- Partial index `idx_accounts_home_value_autosync` for the cron scan.

`home_value_estimates` (append-only): `id, account_id, user_id, provider,
value_cents, range_low_cents, range_high_cents, confidence, as_of,
source('initial'|'auto'|'manual_refresh'), created_at`. Indexed by
`(account_id, created_at DESC)` and `(user_id, created_at DESC)`.

## Flows

**Preview** — `POST /api/home-value/estimate` `{ line1, city?, state?, postalCode? }`:
fetches an estimate, persists nothing (so the user sees the number first). Rate
limited per user + IP (each call costs a lookup). Estimate lookup is de-duped
against an immediately-following Link/Add call — see §Cost.

**Link** — `POST /api/accounts/[id]/home-value` `{ address }`: confirms the
account is an eligible property, fetches an estimate (de-duped against a prior
Preview for the same address — see §Cost), persists the encrypted
address + first `initial` estimate row + the balance, enables auto-sync. 201
with the link status. **Re-POSTing on an already-linked property re-points it
to the new address and re-estimates** — this is the "Change address" path (the
`HomeValuePanel` / `HomeValueSection` linked state surfaces a "Change address"
affordance that reopens the address form and calls this endpoint again). This is
the AVM re-estimate path; a plain address edit that does NOT re-estimate goes
through the property edit form / `PATCH /api/accounts/[id]` (`address`), which is
also the only way to set/edit the address on a home that isn't AVM-tracked.

**Status** — `GET /api/accounts/[id]/home-value`: link state + latest estimate.

**Toggle** — `PATCH /api/accounts/[id]/home-value` `{ autoSync?, manualOverride? }`.

**Manual refresh** — `POST /api/accounts/[id]/home-value/sync`: re-estimates now
(rate limited 5/h per user per account); respects the override.

**Detach** — `DELETE /api/accounts/[id]/home-value`: clears the link (history
retained); reverts to a plain manual property.

**Monthly auto-refresh** — `POST /api/jobs/home-value-refresh` (MAIN worker,
bearer `JOBS_TRIGGER_SECRET`), triggered by the consumer's monthly (1st-of-month)
dispatcher over the `MAIN_APP` service binding. Runs on the MAIN worker because
the provider/encryption/mutation layers read `process.env` / the OpenNext
context, which the raw consumer worker doesn't populate. Bounded
(`HOME_VALUE_REFRESH_BATCH`, default 500), best-effort per item, busts the
accounts cache for affected users. No-op when the integration is off.

- **`home_value_last_synced_at` is stamped on EVERY attempted row, not just a
  successful sync (2026-07-01, WORK-4).** The batch candidate query orders by
  this column ascending, so it doubles as the starvation guard: without
  stamping it on failure, a `not_found`/provider-erroring row, a manual
  override, or a non-Plus-skipped account would sort first FOREVER (the
  column never advances for them), and once that set alone reached
  `HOME_VALUE_REFRESH_BATCH` in a single once-a-month `LIMIT` batch, healthy
  accounts would stop refreshing entirely. `runHomeValueRefresh` now stamps
  `home_value_last_synced_at = now()` on every candidate row regardless of
  outcome — a genuinely successful non-override estimate write, a provider
  failure, a manual override skip, a non-Plus skip, or a cleared address —
  reusing the existing column as a "last-attempted" marker rather than adding
  a new one. **Any surface reading this column as "last successful sync"
  is now reading last-ATTEMPT time on a failing/skipped row** — there is no
  separate success timestamp; a row's actual last successful estimate is
  whatever `home_value_estimates` has most recently for that `account_id`
  (`source IN ('auto','manual_refresh')`).

## Cost

One auto refresh per account per month, so monthly spend ≈ auto-sync accounts ×
`HOME_VALUE_COST_PER_LOOKUP` (default $0.20). The daily cost-alerts cron
(`checkHomeValueCost`) surfaces account-count tripwires (250/1k/5k) with
estimated $/mo and per-user outliers (>10 auto-sync properties). Manual refreshes
add a per-user/account rate-limited amount on top.

**Preview→commit de-dupe cache (2026-07-10 cost audit).** The "preview, then
commit" flows — `previewHomeValue` → `addHomeWithValue`/`linkHomeValue` (web
Server Actions) and their REST mirrors (`POST /api/home-value/estimate` →
`POST /api/accounts/[id]/home-value`) — were each independently billing a
provider lookup for the IDENTICAL address seconds apart (an "Add a Home" cost
double-billing every home added). `estimateByAddressCached`
([lib/home-value/cached-estimate.ts](../lib/home-value/cached-estimate.ts))
wraps `getHomeValueProvider().estimateByAddress()` in a KV read-through cache
(`env.KV_CACHE`, **TTL 600s**) so a preview immediately followed by a commit
costs exactly one provider call. Key = `homeval:` + a SHA-256 hash of the
NORMALIZED address (lowercased, trimmed, whitespace-collapsed
`line1|city|state|postalCode`, using the already schema-parsed fields).
Deliberately **NOT per-user** — an AVM estimate is a provider figure for an
address, not user-specific data, so two household members (or a web preview
followed by a mobile commit, or vice versa) requesting the same address within
the window also dedupe onto one provider call; this falls out of the key
shape rather than being a behavior any caller depends on. Only a **successful**
estimate is cached — a thrown `HomeValueError` (rate-limited, not-found,
transient, …) always propagates uncached, so the very next attempt retries the
live provider instead of replaying a failure for the TTL. The Plus-tier gate,
rate limits, and account ownership/eligibility checks all run at every call
site **before** the cache lookup — the cache sits strictly inside those gates
and can never be used to bypass one. **Not used** by the monthly refresh cron
([lib/home-value/refresh.ts](../lib/home-value/refresh.ts)) or the manual
"Refresh now" action/route (`refreshHomeValue`,
`POST /api/accounts/[id]/home-value/sync`) — both exist specifically to fetch
a fresh value on demand, so they call the provider directly, uncached.

## Web ↔ Mobile parity

REST surface is the shared contract (shapes in
[schemas/api/responses.ts](../schemas/api/responses.ts):
`homeValueEstimateResponseSchema`, `homeValueLinkResponseSchema` — new fields
`.optional()`). Stable error codes: `address_not_found`, `invalid_address`,
`provider_unavailable`, `provider_busy` — never rename.

## Implementing files

- Provider: [lib/home-value/provider.ts](../lib/home-value/provider.ts),
  [index.ts](../lib/home-value/index.ts),
  [providers/rentcast.ts](../lib/home-value/providers/rentcast.ts),
  [http.ts](../lib/home-value/http.ts), [refresh.ts](../lib/home-value/refresh.ts),
  [cached-estimate.ts](../lib/home-value/cached-estimate.ts) (preview→commit
  de-dupe cache — see §Cost)
- Mutations: [lib/mutations/home-value.ts](../lib/mutations/home-value.ts)
- Routes: `app/api/home-value/estimate`, `app/api/accounts/[id]/home-value`
  (+ `/sync`), `app/api/jobs/home-value-refresh`
- Cron wiring: [src/workers/queue-consumer.ts](../src/workers/queue-consumer.ts)
  (monthly dispatcher), cost: [src/workers/cron/cost-alerts.ts](../src/workers/cron/cost-alerts.ts)
- Migration: [src/db/migrations/0106_home_value_integration.sql](../src/db/migrations/0106_home_value_integration.sql)

## UI

**Adding a home is a first-class entry point** (no buried `Other → Property`
subtype — `property` was removed from the generic subtype picker on both
platforms). The dedicated flow is address-first: enter an address → preview the
estimate → it creates the property account *seeded with that value* and turns on
auto-tracking in one step (no manual amount). A manual-value fallback covers an
address that can't be valued or the AVM feature being off.
- **Web** — the accounts page action bar is **Connect a Bank + an "Add account ▾"
  menu** of named kinds (Cash/Checking/Savings, Credit card, Loan/Mortgage,
  Investment, **Home / property**, Vehicle, Other), each routing to a tailored
  form ([AccountsManager.tsx](../app/(app)/app/accounts/AccountsManager.tsx) +
  [AddHomeForm.tsx](../app/(app)/app/accounts/AddHomeForm.tsx)). Combined
  create+link via the `addHomeWithValue` Server Action
  ([app/(app)/_actions/home-value.ts](../app/(app)/_actions/home-value.ts)).
- **Mobile** — an **"Add account" ActionSheet** surfaces "🏠 Home or property"
  ([AddHomeSheet.tsx](../mobile/components/accounts/AddHomeSheet.tsx), create+link
  via the existing REST endpoints) alongside the generic manual add. The
  non-home kinds keep mobile's existing visible type/subtype chips (already
  discoverable — the web "two-dropdown maze" the menu solves doesn't exist on
  mobile), so the kind-menu itself is a deliberate web-only refinement.

**Editing a property** uses a home-appropriate form (Name + Current value), NOT
the generic Account type/Subtype editor — editing a home used to open "edit
options for a regular account" (2026-06-25 report). On **web** the edit path
resolves EVERY manual account to the same locked, purpose-built form its add
"kind" uses (`editConfigForAccount` in
[account-form-config.ts](../app/(app)/app/accounts/account-form-config.ts),
unit-tested in `__tests__/app/accounts/account-form-config.test.ts`); a home
gets the property form (Name + Current value + **Property address**). On
**mobile** the property row edits with the same Name + Current value + address
form ([accounts.tsx](../mobile/app/(app)/accounts.tsx)), other kinds keep the
existing generic chip form. The **address is editable directly on this form**
(plain attribute, no Plus / no re-estimate); the "Change address" affordance in
the tracking controls below is the AVM re-estimate variant for linked rows.

**Per-property tracking controls** (on a linked row):
- **Web** — `HomeValuePanel` ([app/(app)/app/accounts/HomeValuePanel.tsx](../app/(app)/app/accounts/HomeValuePanel.tsx))
  inline under property rows (owner-only, gated on `homeValueEnabled`): value/range,
  refresh, **change address** (re-link), auto-sync + keep-my-manual-value
  toggles, stop-tracking.
- **Mobile** — `HomeValueSection` ([mobile/components/accounts/HomeValueSection.tsx](../mobile/components/accounts/HomeValueSection.tsx))
  under property rows; self-fetches link state via `api.accounts.homeValue.get`
  (404s → renders nothing when the feature is off); same controls incl. **change
  address**. Error copy in `mobile/lib/errors/messages.ts`.

## Open items (tracked follow-ups)

- **Per-household link cap** — currently soft (cost-alert outlier detection
  only); a hard link-time cap is a product decision, deliberately not guessed.
- **`is_manual_override` auto-set** — editing a linked property's balance via the
  normal account-edit path could flip the override automatically; today the user
  toggles "Keep my manual value" explicitly.

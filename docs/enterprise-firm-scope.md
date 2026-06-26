# Enterprise / Firm — Minimal Slice Scope (DRAFT proposal)

Status: **proposal, not built.** This is the scope for the smallest thing that lets a
firm buy seats for its advisors and have the product *function* — org structure +
gating + provisioning, with billing run **manually (concierge)** until volume justifies
automation. Deliberately defers the enterprise-readiness track (SOC 2, SSO, invoicing,
supervisory roll-up).

Terminology: an **advisor** is functionally a **coach** in this codebase. A **firm /
organization** is a new entity that sits *above* coaches — which does not exist today.

---

## Design decisions baked into this slice

1. **Firm-sponsored clients reuse `sponsored_seats` unchanged.** A firm advisor is a
   coach; the clients they sponsor go through the existing sponsored-seat engine
   (`lib/coach/sponsorship.ts`) and the existing `sponsorCovered` gate source
   (`gateForApp`). *Who pays* (the firm, via manual billing) is a billing concern, not a
   gating one — so **client access needs zero new gate code.** This is the single biggest
   simplification.
2. **Advisor access bundles from ONE org subscription** via a new gate source
   (`orgSub` / `isOrgAdvisor`) — mirrors how household + sponsor sources were added.
3. **`profiles.role` is NOT changed for advisors** — an advisor stays `role='coach'`.
   The firm principal's authority comes from `organization_members.member_role='org_admin'`,
   gated server-side in the `/firm/*` zone (the "`/coach/*` does its own check downstream"
   pattern), *not* from the hot middleware profile-role path. No `profiles.role` migration,
   and no "this person is both an admin and an advisor" conflict.
4. **Billing is a manually-set quantity.** One org Paddle subscription, `billing_subscription_ref`
   pasted in by hand, quantity trued-up monthly by a human. No multi-line metering, no
   arrears engine, no reconcile job in this slice.
5. **Advisors are firm-internal, not public coaches** — provisioning sets them
   non-directory-eligible (`is_accepting_clients = 0`), so they never appear in
   `/api/coaches/directory`.

---

## Data model (3 new tables)

### `organizations` — `compound-core` (read on the gate path; low-growth, like `coach_subscriptions`)

Clone of `coach_subscriptions`' shape + pooled limits + **branding stubs added now**
(columns cheap to add now, expensive to retrofit; rendering deferred).

```sql
-- Apply to: compound-core
CREATE TABLE IF NOT EXISTS organizations (
  id                       TEXT PRIMARY KEY,
  name                     TEXT NOT NULL,
  owner_user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  billing_customer_ref     TEXT,
  billing_subscription_ref TEXT UNIQUE,
  plan                     TEXT,                 -- nullable: concierge orgs may have no self-serve plan
  status                   TEXT NOT NULL DEFAULT 'active'
                             CHECK (status IN ('trialing','active','past_due','cancelled','paused')),
  advisor_seat_limit       INTEGER NOT NULL DEFAULT 0,
  client_limit             INTEGER NOT NULL DEFAULT 0,   -- POOLED across all advisors
  -- branding stubs (rendering deferred to a later phase)
  brand_display_name       TEXT,
  brand_logo_r2_key        TEXT,
  brand_color              TEXT,
  trial_ends_at            TEXT,
  current_period_ends_at   TEXT,
  cancelled_at             TEXT,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_organizations_status ON organizations(status);
```

### `organization_members` — `compound-core`

Advisor (and admin) membership. Partial-unique on active advisor mirrors
`sponsored_seats` / `coach_connections` one-active-row indexes.

```sql
-- Apply to: compound-core
CREATE TABLE IF NOT EXISTS organization_members (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  advisor_user_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  member_role      TEXT NOT NULL DEFAULT 'advisor'
                     CHECK (member_role IN ('org_admin','advisor')),
  status           TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active','invited','removed')),
  seat_started_at  TEXT,
  seat_ended_at    TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_org_members_advisor_active
  ON organization_members(advisor_user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_org_members_org ON organization_members(org_id, status);
```

### `organization_invitations` — `compound-sessions` (invite-table convention, like `client_invitations`)

```sql
-- Apply to: compound-sessions
CREATE TABLE IF NOT EXISTS organization_invitations (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL,
  invited_email       TEXT NOT NULL,
  member_role         TEXT NOT NULL DEFAULT 'advisor'
                        CHECK (member_role IN ('org_admin','advisor')),
  token               TEXT NOT NULL UNIQUE,   -- SHA-256 hex of the raw emailed token
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','accepted','expired','revoked')),
  expires_at          TEXT NOT NULL,          -- 7-day expiry
  accepted_at         TEXT,
  accepted_by_user_id TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_org_invitations_org ON organization_invitations(org_id, status);
```

---

## The gate change (the core integration)

### `schemas/domain/subscription.ts` — `gateForApp`

Add two options and one branch, slotted **right after coach bundling** (precedence:
coach → **org** → household → sponsor → own):

```ts
// new options on gateForApp(...)
orgSubscription?: { status: ...; trial_ends_at?: string | null } | null;
isOrgAdvisor?: boolean;

// new branch (after the coach block, same active/trialing + trial-expiry shape)
const orgSub = options.orgSubscription;
if (orgSub && (orgSub.status === "active" || orgSub.status === "trialing")) {
  const orgTrialExpired = orgSub.status === "trialing"
    && orgSub.trial_ends_at
    && new Date(orgSub.trial_ends_at).getTime() < now.getTime();
  if (!orgTrialExpired) return { allow: true };
}
```

`isOrgAdvisor` is the analogue of `isHouseholdMember` / `isSponsoredClient` — used so a
deny on an advisor whose firm sub lapsed routes to a dedicated
`/app/org-coverage-ended` page (new always-allowed prefix) instead of `/pricing`.

### `lib/subscription.ts`

- Add `orgSub?: GateRow` and `isOrgAdvisor?: boolean` to `GateCacheShape` (same
  legacy-entry "undefined reads as null/false" caveat as the household/sponsor fields).
- Add `invalidateOrgAdvisorGates(env, orgId)` — clone of `invalidateSponsoredClientGates`
  (`lib/coach/sponsorship.ts`): on any org-subscription status change, bust the gate key
  of every active advisor in the org. **This is the firm-wide blast-radius hook** — when
  the org sub lapses, all advisors' caches must flush.

### `middleware.ts` (~line 734, the cache-miss app-route block)

Add one indexed read on the cache-miss + `isAppRoute` path only (same pattern as the
sponsored-seat read directly above it):

```sql
SELECT o.status AS org_status, o.trial_ends_at AS org_trial
FROM organization_members m
JOIN organizations o ON o.id = m.org_id
WHERE m.advisor_user_id = ? AND m.status = 'active' AND m.member_role = 'advisor'
LIMIT 1
```

Populate `orgSub` / `isOrgAdvisor`, include them in the `setCachedGateRows(...)` write and
the `gateForApp(...)` call. ~15 lines, fully parallel to the existing sponsor block.

**Net gate footprint: ~40 lines across 3 files, all mirroring existing patterns.**

---

## Provisioning & invite flow

Clones the coach/household invite machinery (SHA-256 token → HttpOnly cookie → redeem in
`/auth/callback`).

1. **Org creation (concierge in this slice).** For the first firms, insert the
   `organizations` row by hand (admin tool / SQL): set `owner_user_id`,
   `advisor_seat_limit`, `client_limit`, `status='active'`, paste `billing_subscription_ref`
   after setting up the Paddle sub out-of-band. The owner gets an `organization_members`
   row with `member_role='org_admin'`.
2. **Admin invites advisor** at `/firm/advisors` → `createOrgInvitation(orgId, email)`
   (new, clone of `lib/coach/invitations.ts`): enforce `advisor_seat_limit`, store
   SHA-256 token in `organization_invitations`, 7-day expiry, send email to
   `${SITE_URL}/signup?org_invite=<rawToken>`.
3. **`/signup?org_invite=<token>`** validates + stores the raw token in an HttpOnly
   cookie (exact pattern of the client/household invite).
4. **Magic-link signup → `/auth/callback`** → `completePostAuth` detects the `org_invite`
   cookie → `redeemOrgInvitation()`:
   - re-validate token/expiry/seat-limit,
   - `ensureUserBootstrap` (profile row),
   - INSERT `organization_members` (`status='active'`, `member_role='advisor'`),
   - **`provisionAdvisorAsCoach(userId)`** (see below),
   - `invalidateProfileCache` + `invalidateGateCache` for the new advisor.

### `provisionAdvisorAsCoach` — the one genuinely new bit (not a pure clone)

`approveCoachApplication` (`lib/coach/applications.ts:242`) is today the **sole** place
`role` flips to `'coach'` — it also generates `coach_connection_code` and seeds
`coach_settings`. The slice needs a **second sanctioned path** that does the same
coach-bootstrap but skips the application/review (the firm vouches for the advisor).

- **Refactor:** extract the coach-bootstrap body of `approveCoachApplication` into a
  shared `bootstrapCoach(userId, { directoryEligible })` helper; both
  `approveCoachApplication` and `provisionAdvisorAsCoach` call it. Keeps the
  "single chokepoint" invariant honest (one helper, two entry points).
- Firm advisors are provisioned `directoryEligible: false` →
  `coach_profiles.is_accepting_clients = 0`, so they never surface in the public
  coach directory.

---

## `/firm/*` admin console (the bulk of the UI build)

New zone, gated by a server-side `requireOrgAdmin()` helper (own D1 read — low traffic,
not the hot path). Minimal screens:

- **Advisors** — list members + status, invite by email, revoke a seat (sets
  `status='removed'`, `seat_ended_at`; flips that advisor's gate via
  `invalidateGateCache`).
- **Roster (read-only metadata roll-up)** — per-advisor client counts + pooled usage
  (`N / client_limit`). **Metadata only** — no raw client financials in this slice
  (that's the supervisory-access track, gated on legal sign-off).
- **Billing (read-only)** — plan, seat counts, current sponsored-client count, the value
  a human uses to true-up the Paddle quantity. No checkout, no portal.

Follow `PageShell` + `PageHeader` and build a named screen skeleton (house conventions).

---

## Explicitly OUT of this slice (deferred, with where they go)

| Deferred | Why / when |
|---|---|
| Automated multi-line Paddle metering, arrears, reconcile job | Build when >~5–10 firms or high client churn makes manual true-up hurt |
| Invoicing / ACH / PO billing | Build on demand when a firm contractually requires it |
| SSO / SAML | Procurement unlock for *big* firms; Supabase supports it — wire when in a deal |
| Supervisory roll-up of **raw** client data | Needs client-disclosure agreement + attorney pass; roster shows metadata only for now |
| Pooled client-limit **enforcement** | Deferrable — rely on manual monitoring + the existing per-coach `client_limit` initially; add `countOrgActiveClients(orgId)` check at sponsor time in phase 1.5 |
| Branding rendering | Columns stubbed now; render later |
| Org-sub dunning / longer grace | **Risk flagged** — inherits the 14-day sponsor grace for now; firm-wide blast radius means this should be hardened before a *large* firm |
| Mobile firm console | Web-only; note in `mobile/docs/web-parity-gaps.md`. (Advisor + client mobile experiences already work — they're coach/consumer screens.) |
| Self-serve org signup/checkout | Concierge org creation in this slice |

---

## Touchpoints (files)

1. **New migration** `00NN_organizations.sql` (core: `organizations` + `organization_members`),
   `00NN_organization_invitations.sql` (sessions). Each needs the `-- Apply to:` comment.
2. `schemas/domain/subscription.ts` — `orgSubscription`/`isOrgAdvisor` + branch + new
   `/app/org-coverage-ended` redirect target & always-allowed prefix.
3. `lib/subscription.ts` — `GateCacheShape` fields + `invalidateOrgAdvisorGates`.
4. `middleware.ts` — one cache-miss app-route read; populate + cache + pass to gate.
5. `lib/org/` (new) — `organizations.ts` (CRUD + `requireOrgAdmin`), `invitations.ts`
   (create/redeem), `provisioning.ts` (`provisionAdvisorAsCoach`).
6. `lib/coach/applications.ts` — extract shared `bootstrapCoach` helper.
7. `app/auth/callback/*` — detect `org_invite` cookie → `redeemOrgInvitation`.
8. `app/signup/*` — accept `org_invite` param → set cookie.
9. `app/(firm)/firm/*` (new) — console + `requireOrgAdmin` layout gate + skeleton.
10. `specs/` — new `specs/enterprise-organizations.md`; add contract lines to `CLAUDE.md`
    (specs ship with code).
11. `mobile/docs/web-parity-gaps.md` — firm console web-only note.
12. Tests (jest) — `gateForApp` org-bundle branch (incl. trial-expiry + lapse redirect),
    `redeemOrgInvitation` seat-limit race, `provisionAdvisorAsCoach` role flip +
    non-directory. (Per house rule: a guard test per behavior.)

---

## Rough phasing & sizing

- **Phase 0 — concierge pilot (days).** Hand-create one org + a couple advisors via SQL,
  prove the `orgSub` gate bundle end-to-end with one friendly firm. (Could even validate
  with the thinner hack of giving each advisor a coach-sub row, but the real `orgSub`
  source is small enough to just build.)
- **Phase 1 — the minimal slice (~1–2 weeks).** The 3 tables, gate source, invite +
  provisioning, `/firm/*` console, manual-billing field, specs + tests.
- **Phase 1.5 — deferrable hardening (as needed).** Pooled client-limit enforcement,
  branding render, org-sub dunning/grace.

## Open decisions to confirm before building

1. **Can the org admin also be an advisor?** This slice says yes via `member_role`
   (one person, one `organization_members` row that is either `org_admin` or `advisor`;
   if both, they get two rows or we add a `is_advisor` flag). Confirm the expected shape.
2. **Default client tier** — Base (assumed here; predictable cost floor) vs Plus.
3. **Org-sub grace length** — inherit 14 days now, or set a longer firm grace from day one
   given the blast radius?

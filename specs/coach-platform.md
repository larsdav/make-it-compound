# Coach Platform (Compound for Coaches)

## Purpose

The B2B coach platform is the second product on this codebase. Coaches apply
(auto-approved), pick a plan, invite clients, and get read-only access to
connected clients' financial data plus encrypted private session notes. It shares
auth/Stripe/Plaid/DB infrastructure with the consumer app but runs separate
billing, RLS surfaces, and role logic.

## Invariants

- **Coaches are read-only over client data, always.** Coach query paths filter by
  BOTH `coach_id = auth.uid()` AND an active `coach_connections` row. RLS grants
  coaches SELECT only via `is_coach_of(user_id)` — never INSERT/UPDATE/DELETE on
  client data.
- **`/coach/*` and `/admin/*` return 404 (not 403) to unauthorized callers** so
  routes can't be enumerated.
- **Session notes are a hard privacy boundary.** `session_notes` are
  coach-private, encrypted at rest (AES-256-GCM via `encryptSessionNote` /
  `decryptSessionNote`). RLS: owning coach CRUD + admin SELECT, **no client policy
  at all**. Admins browsing `/coach/clients/[id]` do NOT see the notes panel and
  `/coach/clients/[id]/notes` 404s for them — admin bypass does not cross this
  boundary.
- **Client limit is enforced server-side at TWO points.**
  `lib/coach/limits.enforceClientLimit(coachId)` is the single source of truth and
  is called in `createCoachInvitation` (pre-flight) AND `redeemInvitation`
  (re-check at redemption, since the cap may have been hit in between). Never trust
  client-side counts.
- **The canonical connection code is `profiles.coach_connection_code`**
  (`MIC-XXXXXX`). `coach_profiles.connection_code` is DEAD — migration 0070 nulled
  it but couldn't drop it; reads of that column silently return NULL. Never read it.
- **Coach gating cheat-sheet is binding** (see table below). Admin
  (`role='admin'` + `email==ADMIN_EMAIL`) bypasses all gating EXCEPT the
  `/coach/clients/[id]/notes` privacy boundary.
- **Coach tables live in `compound-sessions`**, not core — to preserve core's
  10 GB runway for coach↔client interaction tables.

## Data model (migration 0028 + extensions)

- `coach_profiles` — public-facing coach record; drives apply→approve.
  `application_status`, `application_data`, slug (0029), branding (0033),
  email (0048). Status/limit columns frozen from owner writes.
- `coach_subscriptions` — B2B billing (see
  [subscriptions-and-billing.md](subscriptions-and-billing.md)). Service-role write.
- `session_notes` — encrypted coach-private notes.
- `client_invitations` — coach→client onboarding tokens (7-day expiry,
  service-role write).
- `coach_connections` — `(customer_id, coach_id, status)`; partial unique index
  enforces one active coach per customer.
- `coach_access_log` — append-only audit of coach data accesses; client can read
  their own.
- Extensions: `coach_action_items` (0028b), `coach_messages` (0030),
  `coach_goal_proposals` (0031), `meeting_cadence` (0032), `coach_branding` (0033).
- Helper SQL fns: `coach_active_client_count(uuid)`,
  `coach_has_active_subscription(uuid)`, `expire_stale_client_invitations()`.

### Two avatar columns (do not conflate)
- `profiles.avatar_r2_key` — the coach's **personal** avatar.
- `coach_profiles` directory photo — the **public directory** photo.
- These are separate; the find-a-coach directory falls back to the personal
  avatar when the directory photo is NULL.

## Flows

### Apply → approve (self-serve, auto-approved)
1. Public submits `/coaches/apply` (rate-limited 3/IP/day).
2. `submitCoachApplication` creates the Supabase user (if absent) + inserts
   `coach_profiles` row `application_status='pending'` with background/motivation
   in `application_data`.
3. **Immediately auto-approved** — `approveCoachApplication(userId, userId)` flips
   status→`approved`, bumps `profiles.role`→`coach`, generates
   `profiles.coach_connection_code`.
4. `sendCoachApprovedEmail` to the coach (code + `/coach/onboarding` link); admin
   gets an informational email.
5. Coach signs in → `/coach/onboarding` → picks plan → Stripe Checkout.
6. Stripe webhook upserts `coach_subscriptions`; layout unblocks `/coach/*`.
7. **Activation reminder cron** (`notifyCoachesWithoutSubscription`) emails coaches
   once if 7+ days approved with no active sub. Dedup via KV
   `coach:activation_reminder:<coachId>` (1-year TTL — one reminder ever).

### Client invitation
1. Coach at `/coach/invite` enters client email + optional message.
2. `createCoachInvitation` enforces the client limit, generates a 32-byte hex
   token, inserts `client_invitations` (7-day expiry).
3. Email → client with `${SITE_URL}/signup?invite=<token>`.
4. `/signup?invite=<token>` validates the token, stores it in an HttpOnly cookie.
5. After magic-link auth, `/auth/callback` consumes the cookie → `redeemInvitation`
   (re-checks limit) → creates active `coach_connections` row.
6. Coach is notified the client connected.

### Coach client view
- `/coach/clients/[id]` asserts an active connection on every render and writes to
  `coach_access_log`. Full notes editor at `/coach/clients/[id]/notes`.

## Coach route gating cheat-sheet

| Route | Auth | Role | `coach_profiles` approved | `coach_subscriptions` active |
|---|---|---|---|---|
| `/coach/onboarding` | ✓ | coach | ✓ | not required |
| `/coach/settings` | ✓ | coach | ✓ | not required |
| `/coach/settings/billing` | ✓ | coach | ✓ | not required |
| `/coach` + everything else | ✓ | coach | ✓ | required |
| `/coach/clients/[id]/notes` | ✓ | coach (NOT admin) | ✓ | required |

## Edge cases & rationale

- **Applications no longer require approval action** — `/admin/applications` is
  ops visibility; admins can suspend/revoke, and `approve/rejectCoachApplication`
  remain so suspended/rejected coaches can be flipped back.
- **Plaid cost scales with coach clients.** Growth's 30-client cap × ~4 accounts ×
  $0.30 ≈ $36 Plaid cost vs $99 revenue (~64% margin). See
  [plaid-integration.md](plaid-integration.md).

## Implemented by

- `lib/coach/applications.ts` — apply/approve/reject
- `lib/coach/invitations.ts` — create/redeem (both call `enforceClientLimit`)
- `lib/coach/limits.ts` — `enforceClientLimit`, `clientLimitForPlan`
- `lib/coach/plans.ts` / `lib/coach/billing.ts` — plan source of truth
- `lib/coach/slug.ts` — coach slug
- `lib/encryption.ts` — `encryptSessionNote` / `decryptSessionNote`
- `app/(coach)/*` — coach pages; `app/(coach)/layout.tsx` — gating
- `app/api/coach/*` — connect, disconnect, stripe, avatar, client briefs/exports
- `app/api/coaches/directory/route.ts` — public directory (avatar fallback)

## Tests

- `__tests__/lib/coach/*` (jest) — slug, limits, invitations

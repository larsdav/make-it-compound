# Coach Platform (Compound for Coaches)

## Purpose

The B2B coach platform is the second product on this codebase. Coaches apply,
pass a credential review by the platform admin, then pick a plan, invite clients,
and get read-only access to connected clients' financial data plus encrypted
private session notes. It shares auth/Stripe/Plaid/DB infrastructure with the
consumer app but runs separate billing, RLS surfaces, and role logic.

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
  boundary. The mobile REST mirrors (`/api/coach/clients/[clientId]/notes`
  GET/POST + `/notes/[noteId]` PATCH/DELETE, plus the latest-note preview in
  `GET /api/coach/clients/[clientId]`) enforce the SAME rule: admin bypass is
  refused for read AND write (404), and they call the same
  `lib/coach/session-notes` helpers. Both clients render a session-type badge
  by deriving it from the note's leading markdown heading — there is no `type`
  column and one must not be added; the wire contract stays plain note + date.
  The templates and the derivation (`noteTemplates`, `sessionTypeForNote`,
  `SESSION_TYPE_LABELS`, `noteBodyWithoutHeading`) are shared code in
  `@compound/shared` (`packages/shared/noteTemplates.ts`;
  `mobile/constants/noteTemplates.ts` is a re-export). Web: the notes list
  shows the derived type badge next to each note's date, and the create form
  offers a template picker (Initial Assessment / Monthly Check-in / Goal
  Review, blank = Ad-hoc) that pre-fills the editor — a pre-fill only, the
  save path (`createSessionNote`/`updateSessionNote`) is unchanged. Do not
  add per-type fields to the wire without updating the shared module.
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
- **The client snapshot PDF mirrors the on-screen view — it never re-queries.**
  `POST /api/coach/clients/[clientId]/snapshot-pdf` (re-checking `assertCoachAccess`)
  renders `renderClientSnapshotHtml` from the payload `ClientView` already
  computed for the screen — balance sheet (assets/debt/budget/net worth),
  goals with on-track status, accounts, AND a 6-month income-vs-expense +
  net-saved trend (`spendingTrend`, the progress story). `spendingTrend` is
  optional (older callers/empty activity omit the section). Do NOT add a
  separate "progress report" export — extend this snapshot.

## Data model (migration 0028 + extensions)

- `coach_profiles` — public-facing coach record; drives apply→review→approve.
  `application_status` (`pending` | `approved` | `rejected` | `withdrawn`),
  `application_data` (JSON blob of submitted fields), slug (0029), branding (0033),
  email (0048). Migration 0079 added review infrastructure; migration 0080 replaced
  the credential gate with `practice_description` (free-text, min 20 chars — "How
  do you currently help people with money?"). No credential is legally required for
  financial coaching. Also present: `submitted_at`, `admin_review_note`.
  Status/limit columns frozen from owner writes.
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
- `coach_messages` — lightweight threaded coach↔client chat (see Messaging
  flow below). Plaintext on purpose (routine check-ins; anything sensitive
  belongs in the encrypted `session_notes`). `(coach_id, client_id,
  sender_role, body, read_at, created_at)`, indexed for unread counts both
  directions.
- Helper SQL fns: `coach_active_client_count(uuid)`,
  `coach_has_active_subscription(uuid)`, `expire_stale_client_invitations()`.

### Two avatar columns (do not conflate)
- `profiles.avatar_r2_key` — the coach's **personal** avatar.
- `coach_profiles` directory photo — the **public directory** photo.
- These are separate; the find-a-coach directory falls back to the personal
  avatar when the directory photo is NULL.

## Flows

### Apply → review → approve
1. Public submits `/coaches/apply` (rate-limited 3/IP/day). Form collects name,
   email, and a free-text `practiceDescription` ("How do you currently help people
   with money?", min 20 chars). No credential required — financial coaching is an
   unregulated title.
2. `submitCoachApplication` creates the Supabase user (if absent) + inserts
   `coach_profiles` row with `application_status='pending'`, storing
   `practice_description` and `submitted_at`. `application_data` holds a JSON blob
   of the submitted fields.
3. `sendCoachApplicationReceivedEmail` confirms receipt to the applicant (no
   connection code — that ships only on approval). `sendAdminCoachApplicationEmail`
   notifies `ADMIN_ALERT_EMAIL` with a link to `/admin/coaches/applications`.
4. **Admin reviews** at `/admin/coaches/applications`. The queue shows pending
   applications sorted oldest-first with the applicant's practice description and
   approve/reject actions.
5. On **approve**: `adminApproveCoach` calls `approveCoachApplication(coachId,
   adminId)` — **self-approval is blocked** (`applicantId === approvedById` returns
   an error). This flips `profiles.role`→`coach`, generates
   `profiles.coach_connection_code`, provisions a 30-day trial
   `coach_subscriptions` row, and sends `sendCoachApprovedEmail` (code +
   `/coach/onboarding` link). Audit: `coach.application_approved`.
6. On **reject**: `adminRejectCoach` calls `rejectCoachApplication(coachId,
   adminId, reason)` — sets `application_status='rejected'`, records reason and
   `admin_review_note`, sends `sendCoachApplicationRejectedEmail`. `profiles.role`
   stays `'customer'`. Audit: `coach.application_rejected`.
7. Coach signs in → `/coach/onboarding` → picks plan → Stripe Checkout.
8. Stripe webhook upserts `coach_subscriptions`; layout unblocks `/coach/*`.
9. **Activation reminder cron** (`notifyCoachesWithoutSubscription`) emails coaches
   once if 7+ days approved with no active sub. Queries `WHERE
   application_status='approved'` — pending applicants are never targeted. Dedup via
   KV `coach:activation_reminder:<coachId>` (1-year TTL — one reminder ever).

**Self-approval guard:** `approveCoachApplication` returns an error if
`applicantId === approvedById`. This is enforced in `lib/coach/applications.ts` as
defense-in-depth — the public apply flow no longer calls it with self as approver,
but the guard prevents any future code path from silently re-introducing it.

### Client invitation
1. Coach at `/coach/invite` enters client email + optional message.
2. `createCoachInvitation` enforces the client limit, generates a 32-byte hex
   token, inserts `client_invitations` (7-day expiry).
3. Email → client with `${SITE_URL}/signup?invite=<token>`.
4. `/signup?invite=<token>` validates the token, stores it in an HttpOnly cookie.
5. After magic-link auth, `/auth/callback` consumes the cookie → `redeemInvitation`
   (re-checks limit) → creates active `coach_connections` row.
6. Coach is notified the client connected.

### Coach cancellation
1. `/coach/settings?tab=billing` → `CancelCoachPlanFlow`: impact warning with
   the active-client count + required acknowledgement checkbox → reason capture
   → confirm. `POST /api/coach/stripe/cancel` re-enforces the acknowledgement
   (409 `acknowledge_required`), stores the reason in compound-audit **before**
   the Stripe call, then schedules cancel-at-period-end.
2. Coach keeps full access until period end (gate honors `active` status).
3. On `customer.subscription.deleted`, the webhook ends all pending/active
   `coach_connections` (`removed`), revokes pending `client_invitations`, and
   queues one notification email per active client via EMAIL_QUEUE
   (`coach_cancelled_client_notice`) — clients are told their own data is
   unaffected; the coach's reason is **never** exposed to them.
4. Session notes are retained 90 days post-cancellation, then archived to R2
   (see data-lifecycle-and-retention.md). A resubscribed coach re-invites
   previous clients through the normal invitation flow.

### Coach client view
- `/coach/clients/[id]` asserts an active connection on every render and writes to
  `coach_access_log`. Full notes editor at `/coach/clients/[id]/notes`.

### Messaging (coach ↔ client chat)
- Two-way plaintext thread per coach↔client pair. Coach reads/writes at
  `/coach/clients/[id]`; client reads/writes at `/app/coach-thread` (web) and
  the `coach-messages` screen (mobile).
- **Every send + read is scoped to an active `coach_connections` row.** The
  coach path gates on `assertCoachAccess(coachId, clientId)`; the client path
  resolves its coach id server-side from its own active connection and NEVER
  trusts a coach id from the request. The `lib/coach/messages` data layer
  double-scopes every query by `(coach_id, client_id)` so a missing param
  can't widen results.
- **Admin bypass is read-only for messaging.** An admin viewing a client can
  read the thread but `sendCoachMessage` / the coach POST mirror refuse
  (`isAdminBypass` → forbidden), consistent with the read-only coach boundary.
- **Rate limit:** 60 messages / minute per pair (coach side keyed
  `coach-msg:<coachId>:<clientId>`, client side `client-msg:<userId>`),
  enforced in the action + REST layers (NOT the data layer). Body cap 4000
  chars.
- **Side effects on send** (shared `lib/mutations/coach-messages.dbSendCoachMessage`):
  `notify()` the recipient (`coach_message` type — always-on, no pref gate) +
  `pushInvalidate(recipientId, ["coach_messages"])` for live refetch. See
  [notifications-and-realtime.md](notifications-and-realtime.md).
- **Parity:** web Server Actions
  (`messages.actions.ts`, `coach-messages.actions.ts`) and the REST mirrors
  (`/api/coach/clients/[clientId]/messages`, `/api/coach/messages`) call the
  same shared helpers; response shapes live in `schemas/api/responses.ts`.

## Coach route gating cheat-sheet

| Route | Auth | Role | `coach_profiles` approved | `coach_subscriptions` active |
|---|---|---|---|---|
| `/coach/onboarding` | ✓ | coach | ✓ | not required |
| `/coach/settings` | ✓ | coach | ✓ | not required |
| `/coach/settings/billing` | ✓ | coach | ✓ | not required |
| `/coach` + everything else | ✓ | coach | ✓ | required |
| `/coach/clients/[id]/notes` | ✓ | coach (NOT admin) | ✓ | required |

## Edge cases & rationale

- **Applications require admin review before a coach can access the platform.**
  The queue is at `/admin/coaches/applications`. `approveCoachApplication` and
  `rejectCoachApplication` in `lib/coach/applications.ts` are the only paths
  that change `application_status`; rejected coaches can be re-approved by admin.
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
- `lib/coach/messages.ts` — message data layer (double-scoped reads, send,
  unread counts, mark-read); `lib/mutations/coach-messages.ts` — shared send
  mutation (notify + pushInvalidate) behind both web actions + REST mirrors
- `components/coach/MessageThread.tsx` — shared web thread UI (both viewers);
  `app/(coach)/coach/clients/[id]/messages.actions.ts` +
  `app/(app)/app/coach-messages.actions.ts` — Server Actions;
  `app/api/coach/clients/[clientId]/messages` + `app/api/coach/messages` —
  REST mirrors; `apps/mobile/app/(app)/coach-messages.tsx` — mobile screen
- `app/(coach)/*` — coach pages; `app/(coach)/layout.tsx` — gating
- `app/api/coach/*` — connect, disconnect, stripe, avatar, client briefs/exports
- `app/api/coaches/directory/route.ts` — public directory (avatar fallback).
  Non-personalized payload → results KV-cached shared across users (~10min, keyed
  by specialty/cursor/limit) via `lib/coach/directory-cache.ts`; busted by
  `invalidateCoachDirectoryCache(env)` on application approval +
  `is_accepting_clients` toggle.

## Tests

- `__tests__/lib/coach/*` (jest) — slug, limits, invitations

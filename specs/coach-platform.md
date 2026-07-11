# Coach Platform (Compound for Coaches)

## Purpose

The B2B coach platform is the second product on this codebase. Coaches apply,
pass a credential review by the platform admin, then pick a plan, invite clients,
and get read-only access to connected clients' financial data plus encrypted
private session notes. It shares auth/billing/Plaid/DB infrastructure with the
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
  `decryptSessionNote`); a read that can't decrypt (wrong key after a botched
  rotation, corrupt/tampered ciphertext) degrades to a safe placeholder ("This
  note could not be decrypted. Please contact support.") and never surfaces the
  raw `enc:v1:…` ciphertext. RLS: owning coach CRUD + admin SELECT, **no client
  policy at all**. Admins browsing `/coach/clients/[id]` do NOT see the notes panel and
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
- **Founder admin bypass for coach-invite gating (2026-07-09).** Sending/listing/
  resending a coach invite is gated by TWO independent checks — an approved
  `coach_profiles` row (`resolveCoachInviteCaller`, `lib/coach/access.ts`, shared
  by the web Server Action and both REST mirrors) and an active/trialing
  `coach_subscriptions` row (`enforceClientLimit`, `lib/coach/limits.ts`). Neither
  had an admin bypass before 2026-07-09 even though the `/coach/*` layout
  (`app/(coach)/layout.tsx`) already bypassed both for `role='admin'` at the
  page level — a real gap: the founder could load `/coach/invite` but every send
  attempt 403'd with `no_active_coach_subscription`. Both functions now consult
  `isPlatformAdminById`/`isPlatformAdmin` (`lib/auth/require-admin.ts`) ONLY when
  the underlying check would otherwise deny, fail closed on error — same
  invariant as the consumer billing bypasses in
  [subscriptions-and-billing.md](subscriptions-and-billing.md). The same pattern
  covers the white-label Pro-plan gate (`saveBranding` in `lib/coach/branding.ts`
  and `POST /api/coach/brand-logo`) — never widen either bypass to a bare
  `role='admin'` check, and never hand-edit `coach_subscriptions` (Paddle webhook
  single-writer invariant, CLAUDE.md) to fake an active plan instead.
- **Every `client_invitations` read/write is coach_id-scoped (2026-07-01,
  API-1).** `resendInvitation` (`lib/coach/invitations.ts`) verifies ownership
  via `WHERE id = ? AND coach_id = ?` before refreshing the token. BOTH the REST
  mirror (`POST /api/coach/invites/[invitationId]/resend`) AND the web Server
  Action twin (`resendCoachInvite`, `app/(coach)/coach/invite/actions.ts`)
  re-read the invitation afterward (to fetch the invited email + personal message
  for the reminder send) — that re-read MUST bind `coach_id = ?` too (both now
  do, `WHERE id = ? AND coach_id = ?`), or a coach could resend, and thereby
  exfiltrate the invited email address of, another coach's invitation. Never add
  a second `client_invitations` lookup that trusts a prior call's ownership check
  instead of re-scoping itself.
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
  Migration 0091 added the optional application methodology answers:
  `preferred_budget_method` (NULL = "Not sure yet"/unanswered) and
  `preferred_allow_client_choice` (NULL = unanswered). Status/limit columns
  frozen from owner writes.
- `coach_subscriptions` — B2B billing (see
  [subscriptions-and-billing.md](subscriptions-and-billing.md)). Service-role write.
- `session_notes` — encrypted coach-private notes.
- `client_invitations` — coach→client onboarding tokens (7-day expiry,
  service-role write).
- `coach_connections` — `(customer_id, coach_id, status)`; partial unique index
  enforces one active coach per customer. `inactive_at` (0092, Gap 5) —
  client-subscription cancellation soft-pauses the connection (status stays
  `active`, data preserved); cleared automatically on reactivation.
- `coach_access_log` — append-only audit of coach data accesses; client can read
  their own.
- Extensions: `coach_action_items` (0028b), `coach_messages` (0030),
  `coach_goal_proposals` (0031), `meeting_cadence` (0032), `coach_branding` (0033).
- **Live session mode (2026-06-12)** — during a call the coach pushes an
  ALLOWLISTED /app screen (`SESSION_NAV_TARGETS` in
  `lib/coach/session-nav.ts` — never settings/billing/security) to the
  client's open tabs. Transport rides the existing NotificationHub DO
  (`session_nav` broadcast via `pushSessionNav` in lib/realtime.ts +
  the consumer's `__notify-internal` third shape) — no new Durable Object.
  Coach UI: `SessionNavBar` on the client detail page (server action
  `pushSessionNavAction`, coach-only via assertCoachAccess, admin bypass
  refused, 30/min KV rate limit, audit `coach.session_nav_pushed`). Client
  UI: `SessionFollowListener` in the (app) layout — first push shows a
  consent toast ("Follow along"), later pushes auto-follow for that tab;
  the path is re-validated client-side against /app. **View-state only,
  never data** — the coach zone stays read-only on client data. Mobile
  client-follow is deferred (mobile/docs/session-handoff.md).
- **White-label co-branding (Pro tier)** — `lib/coach/branding.ts`: logo +
  tagline (≤80 chars) on the connected client's portal sidebar (read-gated
  to Pro; data survives a downgrade). 2026-06-12: the client snapshot PDF
  also co-brands (band eyebrow = practice name, footer = "Prepared by
  <coach> · Powered by Compound") via the optional `coachBrand` input on
  `renderClientSnapshotHtml` — same Pro gate, best-effort (a branding read
  failure exports plain Compound branding), skipped for admin bypass. Scope
  is deliberately CO-branding, not full white-label (no custom domains, no
  app reskin).
- `coach_assignments` (0102, 2026-06-12) — between-session HOMEWORK: like an
  action item but with CONTENT (markdown `body` ≤20k chars — the lesson /
  instructions) plus a client-writable `client_note` response. Access model
  mirrors action items exactly: coach writes title/body/due/dismiss
  (soft-dismiss only — `status='dismissed'` hides it from the client, rows
  are never hard-deleted); the CLIENT can only flip `open<->done` and write
  `client_note` (lib/coach/assignments.ts double-scopes every path; admin
  bypass is read/write-refused like session notes). Surfaces: coach client
  detail `AssignmentsPanel` + dashboard `HomeworkCard` (web), REST mirrors
  `GET/POST /api/coach/clients/[clientId]/assignments`,
  `PATCH/DELETE .../assignments/[assignmentId]`, client
  `GET /api/assignments` + `PATCH /api/assignments/[id]`
  (`{status}` or `{clientNote}`). Mobile screens deferred with a note in
  mobile/docs/session-handoff.md (API methods + queryKeys are wired). V1 is
  text homework — video/curriculum stays out of scope, on whatever external
  tool the coach uses (Out of Scope holds).
- `coach_messages` — lightweight threaded coach↔client chat (see Messaging
  flow below). Plaintext on purpose (routine check-ins; anything sensitive
  belongs in the encrypted `session_notes`). `(coach_id, client_id,
  sender_role, body, read_at, created_at)`, indexed for unread counts both
  directions.
- `coach_onboarding_progress` (0091, compound-core) — one row per approved
  coach: the post-approval first-run checklist on `/coach`. Four step flags
  (`step_methodology_set`, `step_custom_template_created`,
  `step_first_client_invited`, `step_first_session_note`) plus
  `completed_at` (non-null = done or dismissed, never shown again). Created
  at approval; coaches approved before 0091 get a row backfilled with
  `completed_at = now` on first dashboard load so the checklist never
  appears retroactively.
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
   unregulated title. Two OPTIONAL methodology questions (migration 0091): "What
   budgeting method do you use with clients?" (the four methods + "Not sure yet")
   and "Do you want clients to choose their own method?". Neither blocks
   submission; answers are stored on `coach_profiles.preferred_budget_method`
   (NULL = not sure/unanswered) and `preferred_allow_client_choice`
   (NULL = unanswered, distinct from an explicit 0).
2. `submitCoachApplication` creates the Supabase user (if absent) + inserts
   `coach_profiles` row with `application_status='pending'`, storing
   `practice_description` and `submitted_at`. `application_data` holds a JSON blob
   of the submitted fields.
3. `sendCoachApplicationReceivedEmail` confirms receipt to the applicant (no
   connection code — that ships only on approval). `sendAdminCoachApplicationEmail`
   notifies `ADMIN_ALERT_EMAIL` with a link to `/admin/coaches/applications`.
4. **Admin reviews** at `/admin/coaches/applications`. The queue shows pending
   applications sorted oldest-first with the applicant's practice description,
   methodology preference + client-choice answer (informational only), and
   approve/reject actions.
5. On **approve**: `adminApproveCoach` calls `approveCoachApplication(coachId,
   adminId)` — **self-approval is blocked** (`applicantId === approvedById` returns
   an error). This flips `profiles.role`→`coach`, generates
   `profiles.coach_connection_code`, seeds `coach_settings` from the application's
   methodology answers (`ON CONFLICT DO NOTHING`; fallback `plan_ahead`/0 when
   unanswered; a `custom` preference also seeds a `plan_ahead` DEFAULT because
   custom can't be a default before a template exists — the onboarding checklist
   drives template creation), creates the `coach_onboarding_progress` row, and
   sends `sendCoachApprovedEmail` (code + `/coach/onboarding` link + "first three
   steps" list; names the method when the application answered the question).
   Audit: `coach.application_approved`.
6. On **reject**: `adminRejectCoach` calls `rejectCoachApplication(coachId,
   adminId, reason)` — sets `application_status='rejected'`, records reason and
   `admin_review_note`, sends `sendCoachApplicationRejectedEmail`. `profiles.role`
   stays `'customer'`. Audit: `coach.application_rejected`.
7. Coach signs in → `/coach/onboarding` → picks plan → Paddle Checkout.
8. The billing webhook upserts `coach_subscriptions`; layout unblocks `/coach/*`.
9. **Activation reminder cron** (`notifyCoachesWithoutSubscription`) emails coaches
   once if 7+ days approved with no active sub. Queries `WHERE
   application_status='approved'` — pending applicants are never targeted. Dedup via
   KV `coach:activation_reminder:<coachId>` (1-year TTL — one reminder ever).
   Since 2026-07-09 this is the SECOND touch: the day-3
   `coach_plan_recovery` email (see §Coach lifecycle emails below) fires
   first with pricing/seat copy; a coach the KV marker already covers is
   skipped by the day-3 cron, so no coach ever gets more than one recovery
   conversation across the two.
10. **Review-SLA escalation cron** (`notifyStaleCoachApplications`, daily cron,
    2026-06-12): the apply form + received email promise a decision within 2
    business days; any application still `pending` 36+ hours after
    `submitted_at` triggers ONE aggregate admin escalation email
    (`sendAdminAlert`, tag `coach-applications`) linking to
    `/admin/coaches/applications`. Dedup via KV
    `coach:application_sla_escalation:<coachId>` (90-day TTL, written only
    after a successful send so failures retry next day).

**Self-approval guard:** `approveCoachApplication` returns an error if
`applicantId === approvedById`. This is enforced in `lib/coach/applications.ts` as
defense-in-depth — the public apply flow no longer calls it with self as approver,
but the guard prevents any future code path from silently re-introducing it.

### Post-approval onboarding checklist (Gap 10)

A DB-backed checklist card rendered inline at the top of `/coach` (not a
separate page) for newly approved coaches. State: `coach_onboarding_progress`;
shared resolution helper `getCoachOnboardingChecklistState` in
`lib/coach/onboarding.ts` (used by both the dashboard page and the REST route
so web and mobile can't drift).

- **Steps** (no manual checkboxes — each flips automatically as a
  fire-and-forget side effect of the real action, via
  `markCoachOnboardingStep`):
  1. *Confirm your methodology* — completes on viewing or saving methodology
     settings (the `/coach/settings/methodology` page render, REST GET, or
     POST upsert).
  2. *Create your custom template* — shown ONLY when the coach's default
     method is `custom` or their application preference was `custom`;
     completes on the first custom-template save.
  3. *Invite your first client* — completes when the first active
     `coach_connections` row lands (invite redemption or code connect).
  4. *Write your first session note* — completes on the first
     `session_notes` insert.
- **Completion:** when all applicable steps are done the card shows "You're
  all set!" with a Dismiss acknowledgement. The checklist is also dismissible
  at ANY point (`POST /api/coach/onboarding/dismiss`, audit
  `coach.onboarding.dismissed`); partial progress is respected, never forced.
- **Dismissed/completed = `completed_at` set — the checklist is never shown
  again** and the pre-existing profile setup card (photo/bio/clients,
  `CoachSetupChecklist`) resumes its normal behavior. The two cards never
  stack: the onboarding checklist takes precedence while active.
- **Steps never reset.** Changing methodology later does NOT clear step 1;
  `coach_onboarding_progress` rows are only ever flipped forward.
- **Legacy coaches** (approved before migration 0091) have no row — the first
  dashboard load backfills one with `completed_at = now` so they never see
  the checklist retroactively.
- **REST mirror:** `GET /api/coach/onboarding/progress` returns the step
  flags + `should_show` + `custom_step_applicable`
  (`coachOnboardingProgressResponseSchema` in `schemas/api/responses.ts`).
  The mobile coach dashboard renders the same card
  (`mobile/components/CoachOnboardingChecklist.tsx`, Gap 12) over this
  mirror; the methodology/template steps link to the coach settings screen
  (those workflows themselves stay web-only).
- **Empty client list:** once the checklist is gone and the coach has no
  clients, `/coach` shows the "Ready to bring on your first client?" empty
  state with an Invite CTA instead of a blank table.
- **Household clients show ONE card (Gap 2).** The roster (web `/coach`
  enrichment + `lib/coach/roster.ts` for `GET /api/coach/clients`) attaches
  `household { hasPartner, partnerName }` per client; the web ClientsTable
  and the mobile ClientCard render a "Household" badge (hover/label names
  both partners). The coaching relationship stays with the household owner's
  `user_id` — the partner sees coach surfaces read-only through the shared
  budget, and inviting them separately is blocked (see Client invitation).
- **Client cancellation soft-pauses, never removes (Gap 5).** When a CLIENT's
  consumer subscription ends, the connection is NOT deleted or `removed` —
  `coach_connections.inactive_at` is stamped, the coach gets a
  `client_cancelled` email ("data is preserved; the connection restores if
  they resubscribe"), and the client card shows a "Subscription ended" badge
  (web ClientsTable + mobile ClientCard via the roster's optional
  `subscriptionEndedAt`). On reactivation `inactive_at` clears, the coach
  gets `client_reactivated`, and the card returns to normal. (Lifecycle:
  `lib/billing/cancellation-lifecycle.ts`; detail:
  [specs/subscriptions-and-billing.md](subscriptions-and-billing.md).)

### Coach lifecycle emails (funnel crons, 2026-07-09)

Four automated B2B flows to COACHES, all producer crons on the consumer
worker's 09:00 UTC dispatcher, all delivered through the standard
EMAIL_QUEUE → `sendQueuedEmail` pipeline. Items 1–3 ride `USER_DRIP_TYPES`
(Resend-only; marketing safeguards — bounce suppression, per-recipient daily
cap, plan-limit gate, `suppressOutboundMessaging` — plus the profiles
`product_updates` unsubscribe footer, since coaches have profiles rows), with
bodies in `lib/email/templates/coach-funnel.ts` (plan numbers always derived
from `COACH_PLANS`, never hard-coded); item 4 rides `LEAD_MARKETING_TYPES`
with its own enrollment-row unsubscribe channel (see below). Coach mail MAY
mention "Plan Ahead Method" but keeps it minimal — exactly one mention, in
the onboarding day-3 method list (guarded by test). Items 1–3 exclude the
platform-admin founder with the two-signal check (`NOT (role='admin' AND
lower(email)=ADMIN_EMAIL)` — the inverse of `ENGAGEMENT_ELIGIBLE_SQL`, same
`adminEmailBind`; never role alone) and dedupe via `notification_log` rows
typed `reengagement` (item 4's dedup is its enrollment row's step counter —
enrollment only ever happens through the founder-less apply flow). All are
best-effort per coach (one failure never aborts a run).

1. **Onboarding drip** (`coach-onboarding-drip.ts`, day 1/3/7 after the
   `coach_subscriptions` row lands; sub must still be trialing/active).
   Day 1 "invite your first client" (→ `/coach/invite`, names the plan's
   included sponsored seats) — skipped when the coach already has a
   pending/active connection or any sent `client_invitations` row. Day 3
   "make it yours" (default method → `/coach/settings/methodology`;
   white-label paragraph Pro-only) — skipped when branding is configured or
   `coach_settings.updated_at > created_at` (the approval seed writes equal
   timestamps). Day 7 founder note offering a 15-min walkthrough
   (reply-driven, `reply_to` admin, from "David at Make It Compound" —
   mirrors activation-drip day 7). Whole sequence STOPS for launched coaches
   (≥1 active client AND branding-or-method configured). Dedup
   `coach_onboarding:<step>:…`, once per step ever; skips write no row.
2. **Approved-but-never-subscribed recovery** (`coach-plan-recovery.ts`) —
   one email, once ever, ≥3 days after approval, ONLY when no
   `coach_subscriptions` row exists at all (cancelled/past_due = churned,
   excluded). "Your spot is ready", Starter price + 10 included seats from
   `COACH_PLANS`, CTA `/coach/onboarding`. Skips coaches already covered by
   the legacy day-7 KV `coach:activation_reminder` marker (see the apply
   flow, step 9). Dedup `coach_plan_recovery:…`.
3. **Sponsored-seat utilization** (`coach-seat-utilization.ts`, monthly on
   the 1st — same dispatcher gate as the monthly report) — live subs
   (`coachSubLive` rule) whose `includedSponsoredSeats − active seats ≥ 3`;
   at/over-allotment coaches can never qualify. "You have N sponsored seats
   waiting", CTA `/coach/invite`. Dedup `coach_seats:<YYYY-MM>:…`, one per
   calendar month max.
4. **Applied-but-no-plan re-engagement** (`coach-reengagement.ts`, 2026-07-11
   — marketing-plan Track A2; day 3/10/21 after the `/coaches/apply`
   application). Departure from the pattern above: state is a dedicated
   enrollment row (`coach_reengagement_enrollments`, compound-audit 0135,
   written best-effort by `submitCoachApplication` — the apply flow never
   fails over drip bookkeeping; re-application never re-enrolls) delivered
   via `LEAD_MARKETING_TYPES` with the row's OWN stored 48-hex unsubscribe
   token (`/unsubscribe?channel=coach_reengagement`, permanent) rather than
   the profiles footer — though a `product_updates` opt-out is still honored
   at send time. Email 1 "What's blocking you?" (pure reply ask), email 2
   objection handling (price → sponsored-seat math; migration → kit;
   client adoption → `/coaches/demo`), email 3 founder's closing note +
   Calendly ask. Copy source `outreach/templates/reengagement-sequence.md`;
   bodies `lib/email/templates/coach-reengagement.ts`. Send-time gate on
   compound-core: picked a plan (ANY `coach_subscriptions` row) / rejected /
   deletion-scheduled = terminal skip; still-PENDING review = defer (we're
   the blocker — the sequence stretches until approval). Producer mechanics:
   [background-jobs-and-workers.md](background-jobs-and-workers.md)
   §`coach-reengagement.ts` (incl. the deliberate overlap note with the
   approval-anchored recovery touches in item 2 / apply-flow step 9).

Full producer mechanics (windows, pagination, idempotency keys):
[background-jobs-and-workers.md](background-jobs-and-workers.md).

### Client invitation
1. Coach at `/coach/invite` enters client email + optional message.
2. `createCoachInvitation` enforces the client limit, generates a 32-byte hex
   token, inserts `client_invitations` (7-day expiry). Household sharing
   (Gap 2): when the invited email belongs to a household member whose
   household already contains an active client of THIS coach, the invite is
   blocked (reason / stable code `household_partner_of_client`) — one
   household is one client card, never two coaching relationships. Both the
   web action and `POST /api/coach/invites` surface the message naming the
   existing client.
3. Email → client with `${SITE_URL}/signup?invite=<token>`.
4. `/signup?invite=<token>` validates the token, stores it in an HttpOnly cookie.
5. After magic-link auth, `/auth/callback` consumes the cookie → `redeemInvitation`
   (re-checks limit) → creates active `coach_connections` row.
6. Coach is notified the client connected.

### Coach cancellation
1. `/coach/settings?tab=billing` → `CancelCoachPlanFlow`: impact warning with
   the active-client count + required acknowledgement checkbox → reason capture
   → confirm. `POST /api/coach/billing/cancel` re-enforces the acknowledgement
   (409 `acknowledge_required`), stores the reason in compound-audit **before**
   the processor call, then schedules cancel-at-period-end.
2. Coach keeps full access until period end (gate honors `active` status).
3. On `subscription_deleted` (Paddle webhook event), the webhook ends all pending/active
   `coach_connections` (`removed`), revokes pending `client_invitations`, and
   queues one notification email per active client via EMAIL_QUEUE
   (`coach_cancelled_client_notice`) — clients are told their own data is
   unaffected; the coach's reason is **never** exposed to them.
4. Session notes are retained 90 days post-cancellation, then archived to R2
   (see data-lifecycle-and-retention.md). A resubscribed coach re-invites
   previous clients through the normal invitation flow.

### Refer a Coach (coach-refers-coach loop, 2026-07-09)
- Share surface: the **"Refer a Coach" tab** on `/coach/settings?tab=refer`
  (`components/coach/CoachReferralCard.tsx`) — the coach's
  `/r/coach/<code>` link, the give-a-month-get-a-month terms, and their
  applied/rewarded/cap counts from
  `lib/coach/referrals.getCoachReferralStats`. Stats load only when the tab
  is opened (the helper get-or-creates the share code via the consumer
  program's `ensureReferralCode` — one code per user, shared table).
- REST mirror `GET /api/coach/referrals` (role gate coach|admin, shape
  `coachReferralsResponseSchema`); the mobile coach settings screen renders
  the same card as a "Refer a Coach" row → bottom sheet with the native
  share sheet (`mobile/app/(coach)/settings/index.tsx`). Coach-OWN data —
  never client data.
- Attribution: `/r/coach/[code]` → shared `mic_ref` cookie →
  `/coaches/apply`; `submitCoachApplyForm` stamps `coach_referrals`
  (migration 0127) on a FRESH application only. Self-referral blocked;
  existing coaches/applicants blocked; referrer must be an approved coach.
  Reward: the Paddle webhook grants one free month EACH when the referred
  coach's sub turns paid-`active` (never trialing/renewal). Full mechanics +
  invariants: [subscriptions-and-billing.md](subscriptions-and-billing.md)
  §Referral program → Coach-refers-coach arm.

### Coach client view
- `/coach/clients/[id]` asserts an active connection on every render and writes to
  `coach_access_log`. Full notes editor at `/coach/clients/[id]/notes`.

### Discussion points (session-prep 🔖 flags — synced 2026-07-01)
- A coach can flag a client's budget **category** or **transaction** as a
  discussion point for the next session. Toggled on BOTH platforms where the
  rows render: the mobile coach budget/transactions screens, and the web
  ClientView budget rows + transactions table (`DiscussionFlagButton`). The
  web client dashboard also shows the list in `DiscussionPointsCard` with
  per-item "Done" and "Clear all" (mid-session workflow); the page's flag
  buttons and the card stay consistent through a client-side broadcast of
  each mutation's refreshed list (`discussionPointsSync.ts`). Flags were
  device-local Sets before 2026-07-01; they now live in
  `coach_discussion_points` (compound-sessions, migration 0115) so phone
  prep survives reinstalls and follows the coach to the laptop.
- **Coach-private, like session notes:** the coach is sole writer AND sole
  reader; the client has no surface for these, and **admin bypass never
  receives them**. Route: `GET`/`PUT`/`DELETE
  /api/coach/clients/[clientId]/discussion-points` (`assertCoachAccess`,
  bypass refused). Data layer `lib/coach/discussion-points.ts` double-scopes
  every query by `(coach_id, client_id)`.
- `label`/`detail` are display SNAPSHOTS taken at flag time (category name;
  txn description + amount/date) — readers never join the client's
  ledger/category tables, and a later rename can't break the list. Add is an
  idempotent upsert (re-flag refreshes the snapshot); remove/clear are hard
  DELETEs (ephemeral prep notes — no soft delete, no history). Per-client
  cap 200 (abuse backstop).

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

### Booking scheduler (bring-your-own — embed + ingest)
- A coach stores a personal scheduling link in `coach_profiles.booking_url`
  (Calendly / Cal.com / anything). We render a KNOWN provider as an in-app
  **embed** so the client books without leaving Compound; an unrecognized URL
  degrades to the existing outbound link. There is **no native booking engine
  and no per-coach OAuth** — deliberately out of scope (see
  [docs/competitive-matrix.md](../docs/competitive-matrix.md)).
- **Provider detection is centralized** in `lib/coach/scheduler.ts`
  (`detectScheduler` / `schedulerContract`) — suffix-anchored host match
  (`calendly.com`, `*.cal.com`), https-only. Never iframe an `other` origin
  (CSP blocks it + clickjacking/SSRF risk); it falls back to the link.
  Rendering lives in `components/coach/SchedulerEmbed.tsx` (modal on the
  directory/public-profile cards, inline on the connected-coach surface).
  Calendly needs no CSP change; Cal.com's hosts are allowlisted in `lib/csp.ts`.
- **Ingest (`POST /api/coach/booking-ingest`)** — when the client completes a
  booking, the widget's booking-success `postMessage` (origin-guarded) is
  forwarded to this route, which sets the coach's next-session pointer
  (`setNextSessionOnly`, preserving `cadence`; stamps `last_booking_source`,
  migration 0113) and notifies the coach (`notify` `system` type, idempotent
  `dedupeId`). Shared write path: `lib/mutations/coach-booking-ingest.ts`.
- **Anti-spoof invariant (mirrors messaging):** the route resolves
  `(coachId, clientId)` from the caller's own active `coach_connections` row
  server-side and **NEVER trusts identity from the request body** — the
  `postMessage` payload is advisory metadata (`provider`, `startTime`) only.
  Worst case a forged message moves the forger's OWN next-session pointer.
  `startTime` is sanity-bounded (not past, ≤ ~12 months out); a missing/invalid
  time skips the pointer write but still notifies (no regression vs. today).
- **Parity:** the ingest route is a plain REST mirror (mobile-ready); the RN
  WebView embed that forwards the widget event is a tracked follow-up in
  [mobile/docs/web-parity-gaps.md](../mobile/docs/web-parity-gaps.md).

## Coach route gating cheat-sheet

| Route | Auth | Role | `coach_profiles` approved | `coach_subscriptions` active |
|---|---|---|---|---|
| `/coach/onboarding` | ✓ | coach | ✓ | not required |
| `/coach/settings` | ✓ | coach | ✓ | not required |
| `/coach/settings/billing` | ✓ | coach | ✓ | not required |
| `/coach` + everything else | ✓ | coach | ✓ | required |
| `/coach/clients/[id]/notes` | ✓ | coach (NOT admin) | ✓ | required |

"Required" columns are admin-bypassable at the route/page level
(`app/(coach)/layout.tsx`) for every row except the notes boundary. The
invite-sending action layer and the white-label branding Pro-gate enforce
their own independent copies of the `coach_profiles`/`coach_subscriptions`
checks (not just the page load) — see the founder-admin-bypass invariant
above for where those are bypassed too.

## Edge cases & rationale

- **Applications require admin review before a coach can access the platform.**
  The queue is at `/admin/coaches/applications`. `approveCoachApplication` and
  `rejectCoachApplication` in `lib/coach/applications.ts` are the only paths
  that change `application_status`; rejected coaches can be re-approved by admin.
- **Plaid cost scales with coach clients.** Growth's 30-client cap × ~4 accounts ×
  $0.30 ≈ $36 Plaid cost vs $159 revenue (~77% margin). See
  [plaid-integration.md](plaid-integration.md).

## Implemented by

- `lib/coach/applications.ts` — apply/approve/reject
- `lib/coach/invitations.ts` — create/redeem (both call `enforceClientLimit`)
- `lib/coach/limits.ts` — `enforceClientLimit`, `clientLimitForPlan`
- `lib/coach/plans.ts` / `lib/coach/billing.ts` — plan source of truth
- `lib/coach/referrals.ts` — coach-refers-coach loop (stamp/stats/grant);
  `app/(main)/r/coach/[code]/route.ts` — landing;
  `app/api/coach/referrals/route.ts` — REST mirror;
  `components/coach/CoachReferralCard.tsx` — settings-tab share card
- `lib/coach/slug.ts` — coach slug
- `lib/encryption.ts` — `encryptSessionNote` / `decryptSessionNote`
- `lib/coach/messages.ts` — message data layer (double-scoped reads, send,
  unread counts, mark-read); `lib/mutations/coach-messages.ts` — shared send
  mutation (notify + pushInvalidate) behind both web actions + REST mirrors
- `components/coach/MessageThread.tsx` — shared web thread UI (both viewers);
  `app/(coach)/coach/clients/[id]/messages.actions.ts` +
  `app/(app)/app/coach-messages.actions.ts` — Server Actions;
  `app/api/coach/clients/[clientId]/messages` + `app/api/coach/messages` —
  REST mirrors; `mobile/app/(app)/coach.tsx` — mobile screen (messaging is a bottom sheet within the coach tab, not a separate route)
- `lib/coach/discussion-points.ts` — 🔖 session-prep flag data layer;
  `app/api/coach/clients/[clientId]/discussion-points/route.ts` — REST
  (mobile toggles via `mobile/hooks/useDiscussionPoints.ts`; web toggles via
  `components/coach/DiscussionFlagButton.tsx` on ClientView rows, list =
  `components/coach/DiscussionPointsCard.tsx`, cross-widget sync =
  `components/coach/discussionPointsSync.ts`)
- `src/workers/cron/coach-onboarding-drip.ts` / `coach-plan-recovery.ts` /
  `coach-seat-utilization.ts` / `coach-reengagement.ts` — coach
  lifecycle-email producers;
  `lib/email/templates/coach-funnel.ts` — bodies (see §Coach lifecycle emails);
  `lib/marketing/reengagement.ts` + `lib/email/templates/coach-reengagement.ts`
  — Track A2 enrollment state + bodies (copy source
  `outreach/templates/reengagement-sequence.md`)
- `app/(coach)/*` — coach pages; `app/(coach)/layout.tsx` — gating
- `app/api/coach/*` — connect, disconnect, billing, avatar, client briefs/exports
- `app/api/coaches/directory/route.ts` — in-app directory API (avatar fallback).
  Gated by `resolveDirectoryGateAllowed` (2026-07-10) — the SAME 5-min KV gate
  cache (`sub-gate:<userId>`) + `gateForApp` decision the `/app/*` middleware
  gate uses (own sub OR coach bundle OR household coverage OR sponsored seat,
  plus the founder-admin override), falling back to D1 + backfilling the cache
  on a miss, rather than the deliberately-uncached `isEntitledToApp` this
  route called before — the old inline check 403'd the founder (personal sub
  superseded by the coach plan), household partners, and sponsored clients on
  mobile, while the web page (server component behind middleware) let them
  through. INTENTIONAL shift: a sponsored user in their 14-day grace window
  now passes here too, aligned with `/app/*` access — `isEntitledToApp` used
  the stricter no-grace churn-teardown check.
  Non-personalized payload → results KV-cached shared across users (~10min, keyed
  by specialty/cursor/limit) via `lib/coach/directory-cache.ts`; busted by
  `invalidateCoachDirectoryCache(env)` on application approval +
  `is_accepting_clients` toggle.
- `app/(main)/coaches/page.tsx` — PUBLIC indexable directory (2026-07-07,
  growth WS-10/D3a): approved + accepting coaches WITH a `public_slug`, cards
  link to `/c/[slug]`. Consent = the same `is_accepting_clients` flag that
  already indexes the coach's landing page — toggling off removes the coach
  from BOTH surfaces at once. Marketing-layout RSC (edge-cached, no session
  read); D1 read fails soft to an empty state at build time.
  - **Directory demand surfaces (consumer→coach flywheel):** the in-app
    contextual bell nudge (3+ over-budget months in one category →
    `/app/find-a-coach`; [budgets-goals-debts.md](budgets-goals-debts.md))
    and, since 2026-07-09, the monthly **coach-directory nudge EMAIL**
    (`src/workers/cron/coach-directory-nudge.ts` — over budget ≥3 consecutive
    completed months per the precomputed threshold-alert history, no existing
    coach connection, ≤1 per 6 months, supportive zero-shame copy that never
    names categories/amounts; CTA `/app/find-a-coach` + public `/coaches`).
    Selection contract:
    [background-jobs-and-workers.md](background-jobs-and-workers.md)
    (`coach-directory-nudge.ts` bullet).

## Tests

- `__tests__/lib/coach/*` (jest) — slug, limits, invitations,
  discussion-points (scoping, upsert/truncation/cap, hard-delete semantics);
  `referrals.test.ts` — stamping guards (self/non-coach-referrer/existing
  coach), shared-code reuse, claim-first grant (cap, monthly discount shape,
  duplicate-delivery no-op)
- `__tests__/app/coach/apply-self-serve.test.ts` — incl. `mic_ref`
  consumption (fresh-application stamp, blocked-path cookie clear);
  `__tests__/app/api/coach/referrals.test.ts` — REST auth/role gate;
  `__tests__/app/api/webhooks/paddle.test.ts` — the coach grant arm
  (active-only, never trialing, consumer/coach separation, dedup)
- `__tests__/src/workers/cron/coach-onboarding-drip.test.ts` /
  `coach-plan-recovery.test.ts` / `coach-seat-utilization.test.ts` —
  lifecycle-email selection (skip-when-done, stop condition, once-ever /
  once-per-month dedup, founder exclusion, per-coach failure isolation);
  `coach-reengagement.test.ts` + `__tests__/lib/marketing/reengagement.test.ts`
  + `__tests__/lib/email/templates/coach-reengagement.test.ts` — Track A2
  (enrollment idempotency, skip-on-subscription/rejection terminal stamps,
  pending-defer, step selection + due-date CASE, unsubscribe token/stamp,
  copy fidelity);
  `__tests__/lib/email/templates/coach-funnel.test.ts` — copy guards
  (plan-derived numbers, Pro-only white-label, reply-driven day 7,
  single minimal "Plan Ahead" mention, escaping, unknown-step null)

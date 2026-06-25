# Firm / Multi-Advisor Accounts — Design Proposal (2026-06-10)

Status: **PROPOSAL — not implemented.** Competitive-matrix critical gap #5
("Single-coach accounts only"). This documents the design and the product
decisions required before code; the 2026-06-09 gap sprint scored this L-effort /
high-risk, and the blocking items below are pricing/product calls, not
engineering ones.

## What competitors offer

Monarch for Professionals and eMoney both sell to firms: multiple advisors under
one billing entity, with client rosters assigned per advisor and an org-level
admin. Compound's `coach_profiles` is one person; `coach_connections` enforces
**one active coach per customer** with a partial unique index, and billing is
one `coach_subscriptions` row per coach.

## Proposed model (smallest credible firm support)

**A firm is a billing + roster umbrella; client access stays per-coach.**
Keeping `coach_connections` 1:1 (client ↔ one coach) preserves every existing
invariant — access checks, the compliance trail, session-note privacy — and
matches how coaching firms actually work (each client has *their* coach).

### Data model (all in `compound-sessions`, per the coach-tables rule)

- `firms` — `id`, `name`, `owner_coach_id`, `billing_customer_ref`,
  `seat_limit`, `created_at`.
- `firm_members` — `(firm_id, coach_id, role 'owner'|'member', status)`.
  A coach belongs to ≤1 firm. Partial unique index on active membership.
- `coach_profiles.firm_id` (nullable) — denormalized pointer for cheap gating.

### Billing

One Paddle subscription on the firm with a per-seat price (quantity = active
members). Member coaches' individual `coach_subscriptions` are superseded by a
`coach_has_active_subscription()` extension: active personal sub OR active firm
membership. Client limits become firm-pooled (seat_count × per-seat allowance)
enforced in `enforceClientLimit` by summing across `firm_members`.

### Access semantics (the invariant-sensitive part)

- Client data access: UNCHANGED — only the connected coach. Firm owner gets a
  **roster overview** (counts, last-meeting, health flags via the existing
  insights aggregates) but NOT client financial detail and NOT other coaches'
  session notes. This keeps the hash-chained audit story clean: every data
  access is still one coach, one client, one log row.
- Re-assignment: an owner can transfer a client connection to another firm
  coach (client is notified + must consent — same UX as connect/disconnect).
- Directory: coach profile pages gain an optional firm badge; the directory
  entry stays per-coach.

### Migration sketch

1. Migration: `firms` + `firm_members` (+ `coach_profiles.firm_id`).
2. `lib/coach/firm.ts` — membership lookups, seat counting (KV-cached like
   limits).
3. Extend `enforceClientLimit` + subscription gating helper.
4. Paddle: new per-seat price + webhook handling (quantity changes on
   member add/remove) via `getBillingProvider()`.
5. `/coach/firm` settings surface (invite coach by email → existing apply/
   approve pipeline; firms cannot bypass admin credential review).
6. Admin oversight: `/admin/firms`.

## Decisions needed before building (founder calls)

1. **Per-seat price** — e.g. a flat per-coach-seat rate with pooled client
   allowance, vs. discounting the existing $79/$159/$299 tiers per member. The flat-rate
   pricing headline ("no per-client fee") should survive; per-SEAT is fine,
   per-CLIENT is the thing we mock Monarch for.
2. **Does the firm owner see member clients' financial detail?** Proposal says
   no (roster overview only). Compliance-minded firms may want a supervising-
   principal view — that has audit-log and client-consent implications.
3. **Can a firm member also keep a personal (non-firm) roster?** Proposal: no —
   one coach, one billing context, else seat math and limits get ambiguous.
4. **Beta sequencing** — the coach-first beta targets solo coaches; firms can
   wait for pull from actual prospects. Recommendation: keep this post-launch
   unless a firm prospect is in the pipeline.

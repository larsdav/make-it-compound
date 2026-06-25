# Legal Pages ↔ Codebase Audit — 2026-06-09

> **ARCHIVED — point-in-time legal audit (2026-06-09).** Kept for provenance. Note: it verified Stripe as a billing subprocessor, but Stripe was removed 2026-06-16 — Paddle (Merchant of Record) is now the processor, so the live legal pages need to reflect Paddle. Current legal behavior/contract: `specs/marketing-content-legal.md` and the live `/privacy` + `/terms` pages.

Audit of the live `/privacy`, `/terms`, and `/cookies` pages against actual
codebase data practices. Every factual claim about data collection, storage,
sharing, retention, and billing behavior was checked against the implementing
code. Substantive fixes were applied in the same change; all three legal
versions were bumped to `2026-06-09` and the content hashes in
`lib/legal/content.ts` were recomputed (existing users will be re-prompted to
accept via the standard re-acceptance flow).

> DRAFT NOTE: the corrected pages remain drafts pending review by qualified
> legal counsel, per standing policy.

## Verified accurate (no change)

- **Plaid section (Privacy §5, Terms §4 "How It Works")** — what Plaid shares
  (balances, transactions, last-four, institution), what it doesn't
  (credentials, full account numbers), token encryption (`lib/encryption.ts`
  AES-256-GCM, incl. `encryptAccountMask`), disconnect-anytime, CFPB §1033
  framing. All match `lib/plaid*` and the revoke path.
- **Coach data boundary (Privacy §11)** — read-only access, opt-in connection,
  coach-private encrypted session notes with no client/admin visibility,
  append-only `coach_access_log` transparency log with `ADMIN_` prefix,
  household-combined visibility. Matches `specs/coach-platform.md` + RLS.
- **Audit-log retention** — 90 days hot → R2 archive; email events 90d/1yr
  split. Matches `src/workers/cron/daily.ts`.
- **Account deletion** — 7-day grace period, full erasure, Plaid revocation.
  Matches the account-deletion workflow.
- **Storage claims** — D1/R2 for financial data, Supabase auth-only, 24-month
  transaction hot window. Match.
- **AI disclaimer (Terms §5.1)** — accurate and thorough.
- **CSV upload mention (Privacy §2)** — accurate; `CsvImport.tsx` exists.
- **Stripe** — billing-only data sharing, no portal data to Stripe. Match.

## Mismatches found and fixed

| # | Page · section | Claimed | Codebase reality | Fix |
|---|---|---|---|---|
| 1 | Privacy §2 + Cookies | Google Analytics runs on the marketing site (incl. `_ga*` cookie table rows and an opt-out add-on link) | **No GA anywhere in the codebase** (no gtag/GTM script). Analytics = Cloudflare (server logs / Web Analytics) + server-side product events | Removed all GA claims; cookie table now lists the real strictly-necessary cookies (`sb-*-auth-token`, `mic-activity`, `mic-mfa-step`) |
| 2 | Privacy §2 | "Analytics tracking … does not apply inside the client portal" | `lib/analytics/track.ts` records server-side product events in Cloudflare Analytics Engine **tagged with the user id and plan tier** (feature-usage only, never transaction contents) | Added an honest "Product analytics inside the app" paragraph |
| 3 | Privacy §3 | No mention of AI processing | Workers AI models process transaction data (auto-categorization, observations, anomaly alerts, NL search, coach briefs) per `specs/ai-features.md` | Added explicit AI bullet: models run on Cloudflare Workers AI, data never sent to outside AI providers, not used for model training |
| 4 | Privacy §8 | Portal data "retained for as long as your subscription is active" | Cancellation deletes nothing; only account deletion erases (and the new win-back email says "we kept your data safe") | Reworded: retained for life of the account; cancellation ≠ deletion |
| 5 | Terms §4 | "We do not retain your bank data after you disconnect … or your portal access ends" | Disconnect revokes the token but **synced transactions remain** (by design — `revokeAllUserPlaidItems` severs the connection only) | Reworded: no new retrieval after disconnect; existing history stays until user/account deletion |
| 6 | Terms §10 | "cached transaction history is deleted within 30 days of access ending" | **No such purge job exists**; data is retained for resubscription | Reworded to match reality (retention until account deletion) |
| 7 | Terms §10b | Annual-renewal reminder email 15–45 days before renewal (ARL compliance promise) | **Not implemented anywhere** | **Implemented in code**: `src/workers/cron/renewal-reminder.ts` (daily, T-30d, one per renewal period, `renewal_reminder` email via EMAIL_QUEUE) |
| 8 | Terms §13.5 | Session notes "permanently deleted" 90 days after coach cancellation | New behavior (Task 4): archived to R2 as ciphertext, not deleted | Reworded: removed from platform → encrypted cold storage |
| 9 | Privacy §11 | Coach lapse: "connection record is preserved … regain access without re-inviting the client" | New behavior (Task 4): connections end at subscription end, clients notified, re-invite required | Reworded to the new flow |

## Flagged, not fixed (decision needed)

- **[VERIFY] Cloudflare Web Analytics** (Cookies §5, Privacy §2): no beacon
  script in the repo. If it's enabled via Cloudflare dashboard auto-injection
  this is accurate; if not, drop the section. Check the CF dashboard.
- **[VERIFY] Privacy §10 "teen budget summary" family-share feature**: no such
  feature was found in the codebase. The paragraph is written conditionally
  ("some optional features … may") so it isn't false, but consider removing it
  until the feature exists.
- **Sentry** is not listed among third-party services (Privacy §7) or on
  `/subprocessors`. `sendDefaultPii: false` and errors are redacted, but error
  payloads still transit Sentry. Recommend adding it on the next counsel pass.
- **Monthly trial length drift**: Terms reference the pricing page for trial
  length; `pricing-constants.ts` says `TRIAL_DAYS = 7` while CLAUDE.md/product
  copy elsewhere says 14-day trial. Reconcile before launch.

## Process notes

- Both page edits required hash recompute in `lib/legal/content.ts`
  (enforced by `__tests__/lib/legal/content-hash.test.ts`) and a version bump
  in `lib/legal/versions.ts` (substantive changes per the bump rules).
- The Coach Agreement (Terms §13) changed (§13.5), so
  `COACH_AGREEMENT_VERSION` was bumped with it; active coaches will be asked
  to re-accept.

# Gap Implementation Sprint — Decision Record (2026-06-09)

> **ARCHIVED — historical decision record (2026-06-09/10).** A completed sprint's gap analysis; its own addendum notes it was superseded by founder directive. Kept for provenance only.

> **Addendum 2026-06-10 — superseded by founder directive.** The sprint rule
> below (impact ≥ 4 AND effort S/M AND risk ≤ medium) was overridden by an
> explicit instruction to implement the matrix gaps (mobile excluded). Outcome:
>
> - **Gap 3 (holdings/projection)** — IMPLEMENTED. The deliberate pause was
>   reversed by the directive: `/app/retirement` restored, nav link re-enabled,
>   `runFundMetricsDrainCron` back in the daily dispatcher.
> - **Gap 4 (QFX/OFX)** — IMPLEMENTED. `lib/import/ofx.ts` (OFX 1.x SGML +
>   2.x XML/QFX, FITID in-file dedup, OFX sign convention) wired into the
>   existing import dialog; jest coverage added.
> - **Gap 2 residual (property/vehicle)** — IMPLEMENTED minus external
>   valuation. Migration 0082 adds the subtypes (table-rebuild pattern, same as
>   0052/0055/0064/0077); `isAssetAccount`/`isLiabilityAccount`
>   (schemas/domain/account.ts) now classify all net-worth totals; FI math
>   intentionally excludes illiquid subtypes. Zillow-style valuation needs a
>   partner API — still post-launch.
> - **Gap 5 (firm accounts)** — NOT implemented (still fails the risk bar and
>   blocks on pricing/product calls). Design + decision list:
>   [firm-accounts-design.md](../firm-accounts-design.md).
> - **Gap 1 (mobile stores)** — excluded by the directive; remains owned by the
>   CLAUDE.md mobile pre-launch checklist.
>
> The matrix rows were refreshed the same day (follow-up #1 below: done).

Working from the **Critical Gaps (Pre-Launch Blockers)** section of
[competitive-matrix.md](../competitive-matrix.md), per the sprint rule: implement
only gaps scoring **user impact ≥ 4 AND effort S/M AND risk ≤ medium**, and
build nothing that isn't in that section.

Every gap was re-verified against the codebase before scoring. **Two of the
matrix's five critical gaps turned out to be stale** (already built), and the
remaining three all fail the effort/risk bar. **Result: no gap qualified for
implementation in this sprint.** The matrix needs a refresh (noted below).

## Scoring

| # | Matrix gap | Verified state | Impact | Effort | Risk | Decision |
|---|---|---|---|---|---|---|
| 1 | No native app in stores | True, but the blocker is the mobile **pre-launch checklist** (FCM secret, store submission, universal-link IDs) — ops + store process, not app code. The RN client and REST surface exist. | 5 | L (and not a code sprint) | — | **Skip** — tracked by the CLAUDE.md mobile pre-launch checklist, not buildable here. |
| 2 | No manual / non-Plaid accounts | **Stale.** Manual accounts exist end-to-end: `accounts.is_manual`, `createAccount` Server Action + `POST /api/accounts` mirror, manual balances, types incl. loan/investment/`other`. What's genuinely missing vs Monarch is dedicated property/vehicle asset types with external valuation (Zillow). | 2 (residual) | M–L (CHECK-constraint change on a hot table = full-table-copy migration; valuation API is net-new) | Medium-high | **Skip** — core need already served; `other` subtype covers property/vehicles functionally. Matrix row needs correction. |
| 3 | Investment detail balance-only | True. Holdings sync runs; the `/app/retirement` projection UI is **deliberately paused** (fund-metrics drain disabled in `cron/daily.ts`). | 3 | M | Medium | **Skip** — reversing a deliberate product pause is a product decision, not a gap fix. |
| 4 | No CSV/QFX/OFX import | **Stale for CSV.** `app/(app)/app/transactions/CsvImport.tsx` ships a CSV import; export exists at `/api/transactions/export`. QFX/OFX remain unsupported. | 2 (residual, QFX/OFX only) | M | Medium (dedup vs Plaid-synced rows) | **Skip** — impact below bar with CSV already in. Matrix row needs correction. |
| 5 | Single-coach accounts only | True — `coach_profiles` is one person; no firm/seat model. | 4 (for firm prospects; 1 for solo-coach beta) | L (billing tiers, RLS, connection model, client-limit enforcement all touched) | High | **Skip** — fails effort AND risk. Post-launch roadmap item. |

## The task brief's "likely gaps" — all verified already built

These were candidates suggested independently of the matrix; per the sprint
constraint they would have been out of scope anyway, but for the record:

- **CSV / data export** — built (`/api/transactions/export`, plus full data export in Settings → Data & privacy).
- **Transaction search & filter** — built (FTS5-backed search on `/app/transactions`).
- **Budget rollover toggle** — built (`budgets.rollover_cents`, envelope math = `amount_cents + rollover_cents`).
- **Spending / budget-threshold alerts** — built (migrations 0076/0077, `lib/budget/threshold-alerts.ts`, configurable warning %, weekly-dedup via `budget-<tier>-<categoryId>-<YYYY-MM>`).
- **Session note templates (coach)** — *not* built (only outreach email templates exist), but not in the matrix's Critical Gaps → out of sprint scope. Reasonable S-effort candidate for the post-launch list.

## What was built instead

Sprint capacity went to the cancellation/churn flow (reason capture, pause
offer, win-back sequence, coach client-notification path) and a legal-page ↔
codebase reconciliation — see `specs/subscriptions-and-billing.md` and
`docs/legal-audit-2026-06-09.md`.

## Follow-ups

1. **Refresh competitive-matrix.md** — rows for manual accounts (gap 2) and CSV
   import (gap 4) are stale; both are now ✅.
2. Consider **session-note templates** (S, low risk) for the coach-beta polish list.
3. Mobile store submission remains the #1 client-facing gap — owned by the
   CLAUDE.md mobile pre-launch checklist.

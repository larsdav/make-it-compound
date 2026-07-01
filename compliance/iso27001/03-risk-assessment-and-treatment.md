# Risk Assessment & Treatment Plan

**Document:** ISMS-03 | **ISO 27001:2022:** Clauses 6.1.2, 6.1.3, 8.2, 8.3
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** at least annually, on material change, and after any SEV-1.

---

## 1. Methodology (Clause 6.1.2)

Risks are identified as **threat × vulnerability → impact on an asset**
(assets: [04-asset-inventory.md](04-asset-inventory.md); classification:
[05-data-classification.md](05-data-classification.md)).

Each risk is scored on **Likelihood (1–5)** and **Impact (1–5)**; the risk
level is L × I (1–25):

- **Likelihood:** 1 Rare · 2 Unlikely · 3 Possible · 4 Likely · 5 Almost certain.
- **Impact:** 1 Negligible · 2 Minor · 3 Moderate · 4 Major · 5 Severe
  (severe = confirmed customer financial-data breach; existential to the business).

**Risk acceptance criteria:** score **≥ 12** requires active treatment before it
is acceptable; **6–11** is treated where cost-justified, otherwise accepted with
owner sign-off + expiry; **≤ 5** is accepted. Residual risk is accepted
explicitly by the ISMS Owner (Clause 6.1.3(f)).

**Treatment options** (Clause 6.1.3): Modify (add/strengthen a control),
Retain (accept), Avoid (stop the activity), Share (transfer, e.g. to a
sub-processor / MoR). The mapping of controls to Annex A is the SoA
([02](02-statement-of-applicability.md)).

---

## 2. Risk register (live)

Scores are **residual** (after the listed control) unless the status is a GAP.

| ID | Risk | Asset | L | I | Score | Treatment / control | Owner | Status |
|---|---|---|---|---|---|---|---|---|
| R-01 | Customer financial data exfiltrated via app vulnerability (IDOR, auth bypass) | Financial data (D1) | 2 | 5 | 10 | **Modify** — server-derived `user_id` on every query; per-route auth test freezes coverage; 404-not-403; anomaly `detectUnauthorizedAccess`. ([specs/security.md](../../specs/security.md)) | Founder | Treated (accepted residual) |
| R-02 | Plaid access token stolen from DB → attacker pulls bank data | Plaid tokens | 1 | 5 | 5 | **Modify** — AES-256-GCM field encryption, fail-closed in prod; tokens never logged; revoked on disconnect/deletion. ([09](09-cryptography-key-management-policy.md)) | Founder | Treated |
| R-03 | Audit trail tampered to hide malicious activity | audit_log | 1 | 4 | 4 | **Modify** — append-only hash chain + daily integrity cron + R2 external anchoring (`writeAuditAnchor`/`verifyAuditAnchors`); object-lock on anchor bucket. | Founder | Treated |
| R-04 | Encryption key exposed / lost | DATA_ENCRYPTION_KEY | 1 | 5 | 5 | **Modify** — Worker secret only; versioned rotation (`ENCRYPTION_KEY_VERSION` + `DATA_ENCRYPTION_KEY_V<N>`) keeps old ciphertext readable; rotate-on-exposure runbook ([SECURITY.md §6](../../SECURITY.md)). | Founder | Treated |
| R-05 | Account takeover via credential/session theft | Sessions, identity | 2 | 4 | 8 | **Modify** — TOTP MFA + step-up on destructive actions; idle 120m / absolute 12h session caps; HMAC-signed activity cookie; Turnstile fails closed; auth rate limits. | Founder | Treated |
| R-06 | Secret committed to source control | Secrets | 2 | 4 | 8 | **Modify** — gitleaks (full history) + Stripe-key grep gate, now **blocking** `deploy-prod`; secrets validated at boot. | Founder | Treated |
| R-07 | Vulnerable dependency shipped to prod | All app data | 3 | 3 | 9 | **Modify** — `npm audit` + Semgrep SAST blocking CI gates; pinned lockfile. ([11](11-vulnerability-management-policy.md)) | Founder | Treated |
| R-08 | Data loss / corruption (D1 or R2) | All data | 2 | 4 | 8 | **Modify/Share** — D1 Time Travel 30d, R2 cold archives, Supabase PITR; RPO ≤24h/RTO ≤4h. **Residual gap: restore not yet test-verified.** ([13](13-business-continuity-and-dr-plan.md)) | Founder | ◑ (test pending) |
| R-09 | Sub-processor breach (Cloudflare/Supabase/Plaid/Paddle/Resend/Sentry/RentCast) | Data at processor | 2 | 4 | 8 | **Share/Modify** — certified vendors, DPAs, data minimization, least data shared; [07](07-supplier-security-register.md). Residual accepted. | Founder | Treated |
| R-10 | Deleted user keeps being billed / data not fully erased | Financial + billing | 1 | 3 | 3 | **Modify** — `AccountDeletionWorkflow` cancels billing before D1 wipe (2026-06-17 incident fix), registry-derived cross-DB deletes; durable retries. | Founder | Treated |
| R-11 | Runaway third-party cost (Plaid/AVM abuse) | Availability/business | 3 | 2 | 6 | **Modify** — per-household account cap, cost-alert crons, feature kill-switches. | Founder | Accepted |
| R-12 | **Single-operator concentration** (key-person + no duty separation) | ISMS itself | 3 | 3 | 9 | **Modify** — automate the security-critical paths so correctness ≠ human memory; documented runbooks; DR plan. **Residual accepted** given scale; revisit at first hire. | Founder | Accepted (expiry: first hire) |
| R-13 | **No security-awareness training record** (Clause 7.2–7.3 / A.6.3) | ISMS conformity | 3 | 2 | 6 | **Modify** — founder attestation now; formal annual attestation + `registers/awareness-log.md` at second joiner. | Founder | ◑ GAP |
| R-14 | **No periodic access review / DR-restore test / vendor review logged** | ISMS conformity | 3 | 2 | 6 | **Modify** — establish the three registers and complete the first cycle within 90 days. | Founder | ◑ GAP |
| R-15 | Breach-notification obligation missed (72h GDPR / state windows) | Legal/regulatory | 2 | 4 | 8 | **Modify** — [SECURITY.md §5](../../SECURITY.md) defaults + IC decision record; [12](12-incident-response-plan.md). | Founder | Treated |
| R-16 | Paddle billing provider unverified against live account before cutover | Billing integrity | 2 | 3 | 6 | **Modify** — cutover gated on sandbox verification (`docs/billing-provider-paddle-findings.md`); `getBillingProvider()` throws on misconfig. | Founder | Accepted (gated) |

---

## 3. Risk treatment plan — open items

The items below are the current non-treated (◑ / GAP) risks and their plan.
They are the ISMS's active improvement backlog (Clause 10.2) and are tracked in
[registers/corrective-actions-log.md](registers/corrective-actions-log.md).

| Risk | Action | Owner | Target |
|---|---|---|---|
| R-08 | Perform + log a D1 Time-Travel restore test to a scratch DB; record RPO/RTO actuals. | Founder | Within 90 days |
| R-13 | Record annual security-awareness attestation; create awareness register at second joiner. | Founder | Within 30 days |
| R-14 | Run + log first privileged-access review, vendor review, and DR test. | Founder | Within 90 days |
| — (5.35) | Scope an external penetration test before onboarding enterprise/coach volume. | Founder | Before scale event |

---

## 4. Residual risk acceptance

The ISMS Owner accepts the residual risk of all **Treated** and **Accepted**
items above at their stated scores. No open item scores ≥ 12. Acceptances with
an expiry (R-12, R-16) are revisited at the stated trigger.

**Accepted by:** David Larsen (ISMS Owner) — 2026-07-01.

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — methodology + register + treatment plan. |

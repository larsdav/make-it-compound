# Security Policy & Incident Response

This document is the security policy and incident-response (IR) plan for Make It
Compound / Compound. It is the policy companion to the operational playbooks in
[RUNBOOK.md](RUNBOOK.md): SECURITY.md says *what* must happen and *who* decides;
RUNBOOK says *how* to execute it.

Maps to SOC 2 Common Criteria CC7.3–CC7.5 (incident identification, response,
recovery, communication) and supports CC2 (communication) and CC9 (risk
mitigation).

- **Last reviewed:** 2026-06-01
- **Review cadence:** at least annually, and after any SEV-1.
- **Owner:** David Larsen (Founder / Security Lead).

---

## 1. Reporting a vulnerability

If you believe you've found a security issue, email **security@makeitcompound.com**
(or hello@makeitcompound.com until the alias is live). Include steps to
reproduce, affected URLs/endpoints, and any PoC.

- We acknowledge reports within **2 business days**.
- Please give us a reasonable window to remediate before public disclosure.
- Do not access, modify, or delete data that isn't yours; don't run automated
  scans that degrade service. Good-faith research under these terms will not be
  pursued.

Internally found issues are filed as a private issue tagged `security` and
triaged with the severity scale below.

---

## 2. Roles & responsibilities

At current scale the Founder holds every IR role. As the team grows, assign:

| Role | Responsibility |
|---|---|
| **Incident Commander (IC)** | Owns the incident end-to-end; declares severity; makes the containment + notification calls. |
| **Technical Lead** | Executes investigation + remediation (the RUNBOOK playbooks). |
| **Comms Lead** | Drafts customer/regulator notices; updates the status page. |
| **Scribe** | Maintains the incident timeline (decisions, timestamps, evidence links). |

Until those are separate people, the Founder performs all four and the
**Scribe duty is non-optional** — every SEV-1/SEV-2 gets a written timeline.

---

## 3. Severity classification

| Severity | Definition | Examples | Response target |
|---|---|---|---|
| **SEV-1** | Confirmed or strongly suspected breach of confidential data; active exploitation; full outage of a critical path (auth, billing). | Customer financial data exfiltration; audit-chain tamper alert; encryption key exposure; account takeover. | Begin response **immediately**, 24/7. |
| **SEV-2** | Security control degraded or partial outage; no confirmed data loss yet. | A vulnerability being probed; a single account compromise; webhook signature bypass attempt; partial service degradation. | Begin within **4 hours**. |
| **SEV-3** | Low-impact issue, no customer data at risk. | Non-exploitable finding from SAST/dep scan; isolated anomaly that self-resolved. | Next business day. |

When uncertain, **round up**. It is cheaper to stand down a SEV-1 than to
under-respond to a real breach.

---

## 4. Incident response process

Six phases. Don't skip **Preserve** — evidence collected late is evidence lost.

### 4.1 Detect
Signals that open an incident:
- Automated alerts: anomaly detector (`lib/anomaly`), cost/abuse alerts, the
  **daily audit-log integrity check** (`src/workers/cron/audit-integrity.ts` →
  emails `ADMIN_ALERT_EMAIL` on a broken hash chain), Sentry error spikes,
  uptime/status-page alerts.
- A user or external researcher report (§1).
- Something an operator notices in Workers tail logs or the `/admin` dashboard.

Open the incident: declare severity (§3), start a timeline doc, assign IC.

### 4.2 Preserve evidence (before changing anything)
Snapshot the relevant data **before** containment actions mutate it. See
[RUNBOOK §5](RUNBOOK.md#5-investigate-a-suspected-security-incident) for the
exact D1 queries. At minimum capture, for the incident window:
- `audit_log` (compound-audit) — and run `verifyAuditChain()` to confirm the
  chain is intact (or capture which rows broke).
- `coach_access_log` (compound-core), `webhook_events` (compound-audit).
- Relevant Workers tail logs / Sentry events.
Export to a private, access-controlled location (1Password / encrypted store).
Note exact UTC timestamps in the timeline.

### 4.3 Contain
Stop the bleeding without destroying evidence:
- Revoke the affected user's sessions (Supabase `auth.admin.signOut(uid, "global")`).
- Rotate any exposed secret immediately (see §6).
- If a route/feature is the vector, disable it (maintenance gate / feature
  flag / hotfix) rather than leaving it exploitable.
- For active abuse, use Cloudflare WAF / rate rules.

### 4.4 Eradicate
Patch the root cause. Don't restore normal access until the fix has shipped and
been verified. Code fixes go through the normal CI gates (tests, SAST, review).

### 4.5 Recover
Restore service and access. Verify health (`/api/health`), confirm the anomaly
has stopped, remove temporary blocks. For data loss, restore per §7 (D1 Time
Travel / Supabase auth backups) and reconcile.

### 4.6 Notify
See §5. The IC decides *whether* notification is required; the Comms Lead
executes. Update the public status page for availability incidents.

### 4.7 Post-incident review
Within **5 business days** of resolution, write a blameless post-mortem:
timeline, root cause, what detection worked / didn't, customer impact, and
**action items with owners + due dates**. File remediations as tracked issues.
This document is audit evidence — keep it.

### 4.8 Incident log

**2026-06-08-audit-purge** (SEV-1, resolved). The daily audit-integrity cron
flagged 5 of 467 `compound-audit` rows as failing the hash chain. Root cause: on
2026-06-04 a manual `DELETE FROM audit_log WHERE user_id IN (...)` was run against
prod for 7 users processed through the 7-day deletion flow, to "also" scrub their
audit rows. The product deletion flow (`deleteUserD1Rows`) intentionally does NOT
delete `audit_log`; the manual purge was an unnecessary extra step that removed
interior chain rows and orphaned 5 unrelated descendants. **Not a breach — the
tamper-evident control worked.** Detection: correct. What enabled it: a stale spec
invariant ("delete all audit logs for the user") that contradicted the code.
Remediation: (a) corrected the lifecycle spec to mark `audit_log` retained-not-
erased; (b) the 5 orphans left deleted (honoring erasure) and registered in
`lib/audit-known-breaks.ts` so the cron is green while staying tamper-evident; (c)
added the append-only contract to CLAUDE.md + specs/security.md. No data
re-inserted (would re-create erased PII). The two `*.sql` purge artifacts are
preserved as evidence.

---

## 5. Breach notification

A "breach" is unauthorized access to or disclosure of personal/financial data.
The IC determines notification obligations with the following defaults:

- **Affected users:** notify without undue delay once impact is confirmed.
  Include what happened, what data was involved, what we've done, and what the
  user should do (e.g. re-auth, enroll MFA, review account activity). The
  `sendUnusualActivityEmail` path can support targeted user notice.
- **GDPR (EU/UK data subjects):** notify the relevant supervisory authority
  within **72 hours** of becoming aware, where the breach is likely to result
  in risk to individuals.
- **US state laws (e.g. CCPA and state breach-notification statutes):** notify
  affected residents in the timeframe the applicable state law requires
  (generally "without unreasonable delay").
- **Payment data:** card data is handled by Paddle (our Merchant of Record) and
  never stored by us; a card-data breach on our side should not be possible.
  Bank data via Plaid is encrypted at rest — assess token exposure specifically.
- **Partners:** notify Plaid / Paddle / Cloudflare / Supabase per their
  agreements if their surface is implicated.

When in doubt about legal obligations, consult counsel before sending external
notices. Document the decision either way.

---

## 6. Secrets & key management

- All secrets live in Cloudflare Worker secrets / env — never in code. CI runs
  **gitleaks** over full history to catch committed credentials.
- `DATA_ENCRYPTION_KEY`, `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`,
  `JOBS_TRIGGER_SECRET`, `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`,
  `PADDLE_CLIENT_TOKEN`, `PADDLE_*_PRICE_ID`, `PLAID_*`, `RESEND_API_KEY` are the
  high-value secrets. The app **fails to boot in production** if a required
  secret is missing/malformed (`assertEnv()` in instrumentation; field
  encryption fails closed in `lib/encryption.ts`).
- **On suspected exposure:** rotate immediately. `DATA_ENCRYPTION_KEY` supports
  versioned rotation (`ENCRYPTION_KEY_VERSION` + `DATA_ENCRYPTION_KEY_V<N>`) so
  old ciphertext still decrypts while new writes use the new key.
- **Routine rotation cadence (target):** annually, and immediately on any
  suspected exposure or personnel change. Record the last-rotated date per
  secret in the secret manager.

---

## 7. Backups & recovery (summary — full procedure in RUNBOOK §7)

- **Primary data (Cloudflare D1):** D1 **Time Travel** provides point-in-time
  restore for the last 30 days per database. Restore is per-database via
  `wrangler d1 time-travel`. Target **RPO ≤ 24h, RTO ≤ 4h**; test a restore at
  least annually and record the result.
- **Cold archives (R2):** `audit_log`, transactions, webhook/email events older
  than their hot window are archived as NDJSON in R2 and are the durable record
  beyond D1's window.
- **Auth identity (Supabase):** point-in-time recovery per the Supabase plan.

---

## 8. Standing technical controls (evidence)

- **Access:** RBAC + route gating in `middleware.ts`; admin double-gate (role +
  `ADMIN_EMAIL`); MFA (TOTP) with step-up on destructive actions; idle (120m) +
  absolute (12h) session limits.
- **Encryption:** TLS in transit; AES-256-GCM field encryption at rest for
  sensitive fields (fails closed in prod).
- **Audit:** tamper-evident hash-chained `audit_log` with a daily integrity
  check that alerts on any break.
- **Change management:** PR-based flow with typecheck, lint, tests, `npm audit`,
  gitleaks secret-scan, and Semgrep SAST in CI — all six are blocking gates on
  the prod deploy job (`.github/workflows/ci.yml` `deploy-prod` `needs:`).
  Post-deploy health is verified by the external uptime monitor hitting
  `/api/health` (the in-CI smoke-test step was retired 2026-06-02 in favour of
  the always-on monitor).
- **Monitoring:** Sentry (server/worker), Workers tail, anomaly detection,
  cost/abuse alerts, uptime monitors + public status page.

---

## 9. Related documents

- [RUNBOOK.md](RUNBOOK.md) — operational playbooks (outages, rollback, incident
  investigation queries, deletion requests).
- [docs/data-retention.md](docs/data-retention.md) — retention windows + archival.
- [docs/infrastructure.md](docs/infrastructure.md) — system architecture.
- [/subprocessors](app/(main)/subprocessors/page.tsx) — third-party data processors.
- CLAUDE.md — security non-negotiables + implementation notes.

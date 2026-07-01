# Statement of Applicability (SoA)

**Document:** ISMS-02 | **ISO 27001:2022:** Clause 6.1.3(d) — the mandatory SoA
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** at least annually, on any material change, and after any SEV-1.

---

## How to read this document

The SoA lists **all 93 Annex A:2022 controls**, states whether each is
**Applicable**, and — for applicable controls — how it is implemented, with a
citation to the code/config/document that provides the evidence. Controls that
are **Not Applicable (N/A)** carry a justification (ISO requires the exclusion
to be justified, not merely asserted).

**Status legend:** ✅ Implemented · ◑ Partial (works, but with a noted gap) ·
`⚠ GAP` (not yet in place) · N/A (excluded, justified).

Risk linkage: the driving risks are in
[03-risk-assessment-and-treatment.md](03-risk-assessment-and-treatment.md).

---

## A.5 — Organizational controls (37)

| # | Control | Applicable | Status | Implementation / justification |
|---|---|---|---|---|
| 5.1 | Policies for information security | Yes | ✅ | [00-information-security-policy.md](00-information-security-policy.md), reviewed ≥ annually. |
| 5.2 | Information security roles & responsibilities | Yes | ◑ | [00 §6](00-information-security-policy.md), [SECURITY.md §2](../../SECURITY.md). Single operator holds all roles — target separation documented. |
| 5.3 | Segregation of duties | Yes | ◑ | Aspirational at one-person scale; compensating control = automated CI gates that no single push can bypass (`deploy-prod` `needs:` includes `secret-scan`+`sast`). |
| 5.4 | Management responsibilities | Yes | ✅ | [00 §3](00-information-security-policy.md) management commitment. |
| 5.5 | Contact with authorities | Yes | ✅ | Breach-notification duties to DPAs/state AGs in [SECURITY.md §5](../../SECURITY.md). |
| 5.6 | Contact with special interest groups | Yes | ◑ | Monitors Next.js/Cloudflare/Plaid advisories; no formal ISAC membership. |
| 5.7 | Threat intelligence | Yes | ◑ | Dependabot/`npm audit` + Semgrep + Sentry error trends; [11](11-vulnerability-management-policy.md). |
| 5.8 | Information security in project management | Yes | ✅ | Specs + threat models per domain ([15](15-threat-models.md)); security is a first-class spec. |
| 5.9 | Inventory of information & assets | Yes | ✅ | [04-asset-inventory.md](04-asset-inventory.md); data assets in `lib/lifecycle/user-data-registry.ts`. |
| 5.10 | Acceptable use of assets | Yes | ✅ | [00 §5](00-information-security-policy.md) policy statements. |
| 5.11 | Return of assets | Yes | N/A→◑ | No employees to offboard yet; process defined for when a second person joins ([08](08-access-control-policy.md)). |
| 5.12 | Classification of information | Yes | ✅ | [05-data-classification.md](05-data-classification.md). |
| 5.13 | Labelling of information | Yes | ✅ | Field-level classification drives encryption domains (`lib/encryption.ts`) + the data registry. |
| 5.14 | Information transfer | Yes | ✅ | TLS in transit; encrypted exports; DPAs with sub-processors. |
| 5.15 | Access control | Yes | ✅ | [08-access-control-policy.md](08-access-control-policy.md); RBAC in `middleware.ts`. |
| 5.16 | Identity management | Yes | ✅ | Supabase Auth; UUID identifiers; server-derived identity ([specs/security.md](../../specs/security.md)). |
| 5.17 | Authentication information | Yes | ✅ | Magic-link + password (policy `lib/auth/password-policy.ts`, min 11) + TOTP MFA. |
| 5.18 | Access rights (provision/review/revoke) | Yes | ◑ | Role in `profiles.role`; admin double-gated; **periodic access review** = [registers/access-review-log.md](registers/access-review-log.md) (`⚠ GAP` until first review logged). |
| 5.19 | Information security in supplier relationships | Yes | ✅ | [07-supplier-security-register.md](07-supplier-security-register.md). |
| 5.20 | Addressing security within supplier agreements | Yes | ✅ | DPAs with each sub-processor; [07](07-supplier-security-register.md). |
| 5.21 | Managing security in the ICT supply chain | Yes | ◑ | Pinned deps + lockfile + `npm audit` gate; sub-processor selection for posture. |
| 5.22 | Monitoring & review of supplier services | Yes | ◑ | [07 §Review log](07-supplier-security-register.md) — annual vendor review (`⚠ GAP` until first entry). |
| 5.23 | Information security for cloud services | Yes | ✅ | Cloudflare/Supabase config-as-code (`wrangler.jsonc`); least-privilege bindings. |
| 5.24 | Incident management planning & prep | Yes | ✅ | [SECURITY.md §4](../../SECURITY.md), [12-incident-response-plan.md](12-incident-response-plan.md). |
| 5.25 | Assessment & decision on security events | Yes | ✅ | Severity scale [SECURITY.md §3](../../SECURITY.md). |
| 5.26 | Response to security incidents | Yes | ✅ | IR process [SECURITY.md §4](../../SECURITY.md). |
| 5.27 | Learning from incidents | Yes | ✅ | Post-mortem within 5 business days; incident log [SECURITY.md §4.8](../../SECURITY.md). |
| 5.28 | Collection of evidence | Yes | ✅ | Preserve-before-contain; [RUNBOOK §5](../../RUNBOOK.md); audit chain + anchors. |
| 5.29 | Security during disruption | Yes | ✅ | [13-business-continuity-and-dr-plan.md](13-business-continuity-and-dr-plan.md). |
| 5.30 | ICT readiness for business continuity | Yes | ◑ | D1 Time Travel (30d), R2 archives, Supabase PITR; RPO ≤24h/RTO ≤4h — restore test = [registers/dr-test-log.md](registers/dr-test-log.md) (`⚠ GAP` until first test). |
| 5.31 | Legal, statutory, regulatory, contractual requirements | Yes | ✅ | [06-records-of-processing-activities.md](06-records-of-processing-activities.md); [00 §3](00-information-security-policy.md). |
| 5.32 | Intellectual property rights | Yes | ✅ | License compliance via dep management; proprietary code in private repo. |
| 5.33 | Protection of records | Yes | ✅ | Append-only hash-chained `audit_log` + R2 anchoring ([14](14-logging-monitoring-audit-policy.md)). |
| 5.34 | Privacy & protection of PII | Yes | ✅ | [06-records-of-processing-activities.md](06-records-of-processing-activities.md); data minimization; erasure flow. |
| 5.35 | Independent review of information security | Yes | ◑ | Internal audit ([registers/internal-audit-log.md](registers/internal-audit-log.md)); external pen-test = `⚠ GAP` (planned pre-scale). |
| 5.36 | Compliance with policies, rules & standards | Yes | ✅ | CI enforces coding/security rules; [00 §8](00-information-security-policy.md). |
| 5.37 | Documented operating procedures | Yes | ✅ | [RUNBOOK.md](../../RUNBOOK.md), [CLAUDE.md](../../CLAUDE.md) deploy procedure. |

## A.6 — People controls (8)

| # | Control | Applicable | Status | Implementation / justification |
|---|---|---|---|---|
| 6.1 | Screening | Yes | N/A→◑ | No hires yet; background-check step defined for first hire ([08](08-access-control-policy.md)). |
| 6.2 | Terms & conditions of employment | Yes | N/A→◑ | Confidentiality/security clauses to be in the first employment/contractor agreement. |
| 6.3 | Security awareness, education & training | Yes | `⚠ GAP` | No formal awareness record yet — the standing gap in [00 §7](00-information-security-policy.md); founder attestation is the interim baseline. |
| 6.4 | Disciplinary process | Yes | ◑ | Policy violations treated as incidents ([00 §8](00-information-security-policy.md)); formal process at team growth. |
| 6.5 | Responsibilities after termination/change | Yes | N/A→◑ | Offboarding access-revocation checklist in [08](08-access-control-policy.md). |
| 6.6 | Confidentiality / NDAs | Yes | ✅ | Sub-processor DPAs; NDA template for contractors. |
| 6.7 | Remote working | Yes | ✅ | All access via authenticated app + admin double-gate + MFA step-up; no VPN-to-corp-LAN model exists. |
| 6.8 | Information security event reporting | Yes | ✅ | `security@makeitcompound.com` + [SECURITY.md §1](../../SECURITY.md). |

## A.7 — Physical controls (14)

| # | Control | Applicable | Status | Justification |
|---|---|---|---|---|
| 7.1–7.14 | Physical security perimeters, entry, equipment siting, cabling, maintenance, secure disposal, clear desk/screen, etc. | **Mostly N/A** | N/A | Fully serverless: **no owned data-centre, servers, or network hardware.** Physical security of the compute/storage is inherited from Cloudflare and Supabase (SOC 2 / ISO 27001 certified — see [07](07-supplier-security-register.md)). The only physical asset in scope is the operator's endpoint device: **7.7 Clear desk/screen** and **7.9 Security of assets off-premises** ✅ apply and are met by full-disk encryption + screen lock + the same MFA/admin gates on that device. **7.10 Storage media** and **7.14 Secure disposal** ✅ — no removable media holds customer data; endpoint disposal wipes the encrypted disk. |

## A.8 — Technological controls (34)

| # | Control | Applicable | Status | Implementation |
|---|---|---|---|---|
| 8.1 | User endpoint devices | Yes | ✅ | Operator device: disk encryption + lock + MFA; no customer data stored locally beyond ephemeral tooling. |
| 8.2 | Privileged access rights | Yes | ✅ | Admin = `role='admin'` **AND** email = `ADMIN_EMAIL` (`lib/auth/require-admin.ts`, fails closed); destructive actions need step-up MFA. |
| 8.3 | Information access restriction | Yes | ✅ | Server-derived `user_id` on every query; no client-supplied identity ([specs/security.md](../../specs/security.md)). |
| 8.4 | Access to source code | Yes | ✅ | Private repo; deploy secrets are Worker secrets / GH Actions secrets, never in code (gitleaks gate). |
| 8.5 | Secure authentication | Yes | ✅ | Magic-link/password + TOTP MFA; step-up for sensitive ops (`lib/mfa/step-up.ts`, 5-min window); session idle 120m / absolute 12h (`lib/session-timeout.ts`). |
| 8.6 | Capacity management | Yes | ✅ | D1 size cron + shard alert (`src/workers/cron/daily.ts`); cost/abuse alerts. |
| 8.7 | Protection against malware | Yes | ◑ | Managed serverless runtime (no arbitrary binaries); dep scanning; endpoint AV on operator device. |
| 8.8 | Management of technical vulnerabilities | Yes | ✅ | `npm audit` gate + Semgrep SAST + gitleaks in CI ([11](11-vulnerability-management-policy.md)). |
| 8.9 | Configuration management | Yes | ✅ | Config-as-code (`wrangler.jsonc`, `next.config.ts`); env validated at boot (`schemas/env.ts`). |
| 8.10 | Information deletion | Yes | ✅ | `AccountDeletionWorkflow` erases across all six D1 DBs + R2 + Plaid + Supabase + marketing; [data-lifecycle spec](../../specs/data-lifecycle-and-retention.md). |
| 8.11 | Data masking | Yes | ✅ | Bank account masks encrypted at rest; logs scrub sensitive fields (`lib/log.ts`); decrypted values never logged. |
| 8.12 | Data leakage prevention | Yes | ◑ | Field encryption + log scrubbing + CORS lock + CSP; no dedicated DLP appliance (not warranted at scale). |
| 8.13 | Information backup | Yes | ◑ | D1 Time Travel 30d + R2 cold archives + Supabase PITR ([13](13-business-continuity-and-dr-plan.md)); restore test `⚠ GAP` until logged. |
| 8.14 | Redundancy of processing facilities | Yes | ✅ | Cloudflare global edge + managed D1/R2 replication; inherited. |
| 8.15 | Logging | Yes | ✅ | Tamper-evident `audit_log` (hash-chained, migration 0006) + structured app logs ([14](14-logging-monitoring-audit-policy.md)). |
| 8.16 | Monitoring activities | Yes | ✅ | Anomaly detector (`lib/anomaly`), daily audit-integrity cron, Sentry, uptime monitors, cost alerts. |
| 8.17 | Clock synchronization | Yes | ✅ | Cloudflare/Supabase managed NTP; all timestamps UTC ISO-8601. |
| 8.18 | Use of privileged utility programs | Yes | ✅ | No shelled utilities in the serverless runtime; `wrangler` access gated by CF API token. |
| 8.19 | Installation of software on operational systems | Yes | ✅ | Deploys are immutable Worker bundles via CI; no ad-hoc install on "servers" (there are none). |
| 8.20 | Networks security | Yes | ✅ | Cloudflare edge; HTTPS-only (HSTS 2y, `next.config.ts`); WAF/DDoS. |
| 8.21 | Security of network services | Yes | ✅ | Managed CF services; least-privilege service bindings between workers. |
| 8.22 | Segregation of networks | Yes | ✅ | Six separate D1 DBs by data domain; worker split (main vs consumer); scoped bindings. |
| 8.23 | Web filtering | Yes | N/A | No corporate egress proxy; not applicable to a serverless SaaS operator model. |
| 8.24 | Use of cryptography | Yes | ✅ | AES-256-GCM field encryption w/ versioned rotation; HMAC-SHA256 cookies; TLS ([09](09-cryptography-key-management-policy.md)). |
| 8.25 | Secure development life cycle | Yes | ✅ | Specs-first, PR-gated, typed strict; [10](10-secure-development-and-change-management.md). |
| 8.26 | Application security requirements | Yes | ✅ | Zod validation on all `/api/*`; auth-per-route test; [specs/security.md](../../specs/security.md). |
| 8.27 | Secure system architecture & engineering principles | Yes | ✅ | Least privilege, fail-closed, defence-in-depth; [15](15-threat-models.md). |
| 8.28 | Secure coding | Yes | ✅ | Strict TS (no `any`), Semgrep SAST, parameterized queries, no raw `err.message` to users. |
| 8.29 | Security testing in development & acceptance | Yes | ✅ | Jest security suites (`__tests__/security/`), Playwright e2e protected-route checks, api-route-auth test. |
| 8.30 | Outsourced development | Yes | N/A | No outsourced development at present. |
| 8.31 | Separation of dev, test, production | Yes | ✅ | Separate dev/prod workers + per-env D1 (`-dev` suffix); prod messaging suppressed on non-prod (`lib/prod-guard.ts`). |
| 8.32 | Change management | Yes | ✅ | PR flow + CI gates + migration discipline ([10](10-secure-development-and-change-management.md)). |
| 8.33 | Test information | Yes | ✅ | E2E uses seeded synthetic users, not prod PII; separate Supabase test project. |
| 8.34 | Protection of information systems during audit testing | Yes | ✅ | Read-only audit access; audits run against non-prod where feasible. |

---

## Excluded controls summary (justified)

- **A.7 physical (most)** — no owned facilities; inherited from certified cloud
  providers. Only endpoint/off-premises + media-disposal sub-controls apply.
- **A.8.23 web filtering, A.8.30 outsourced development** — not part of the
  serverless-SaaS / single-operator model.
- **A.6.1/6.2/6.5/5.11** — no employees yet; processes defined and marked
  `N/A→◑` (activate on first hire) rather than permanently excluded.

All remaining 93 controls are **Applicable**. Every `⚠ GAP` and `◑` is tracked
with an owner and target in
[03-risk-assessment-and-treatment.md](03-risk-assessment-and-treatment.md).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — full Annex A:2022 SoA. |

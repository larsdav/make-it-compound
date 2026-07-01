# SOC 2 Trust Services Criteria — Control Matrix

**Document:** SOC2-02 | Owner: David Larsen | Effective: 2026-07-01
**Review cadence:** annually and after any SEV-1.

Maps each applicable TSC criterion to the control that satisfies it and the
**evidence** (code/config/document), cross-referenced to the ISO 27001 SoA
([../iso27001/02](../iso27001/02-statement-of-applicability.md)) since the
controls are shared. Status: ✅ in place · ◑ in place, evidence-over-time
pending · `⚠ GAP`.

---

## CC1 — Control Environment

| # | Criterion (abridged) | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC1.1 | Commitment to integrity & ethics | Security policy + management commitment | [00](../iso27001/00-information-security-policy.md) | ✅ |
| CC1.2 | Board/management oversight | Founder = top management; annual management review | [registers/management-review-log.md](../iso27001/registers/management-review-log.md) | ✅ |
| CC1.3 | Structure, authority, responsibility | Roles table (target separation) | [00 §6](../iso27001/00-information-security-policy.md) | ◑ |
| CC1.4 | Commitment to competence | Security-awareness | 6.3 | `⚠ GAP` (CA-05) |
| CC1.5 | Accountability | Policy enforcement = incidents; corrective-action log | [00 §8](../iso27001/00-information-security-policy.md) | ✅ |

## CC2 — Communication & Information

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC2.1 | Quality information for internal control | Tamper-evident audit log + monitoring | [14](../iso27001/14-logging-monitoring-audit-policy.md) | ✅ |
| CC2.2 | Internal communication of responsibilities | CLAUDE.md, specs, SECURITY.md; `security@` intake | [SECURITY.md](../../SECURITY.md) | ✅ |
| CC2.3 | External communication | Sub-processor page, privacy policy, status page, breach notice | [06](../iso27001/06-records-of-processing-activities.md) | ✅ |

## CC3 — Risk Assessment

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC3.1 | Objectives specified | Security objectives O1–O7 | [00 §4](../iso27001/00-information-security-policy.md) | ✅ |
| CC3.2 | Identify & analyze risk | Risk methodology + register | [03](../iso27001/03-risk-assessment-and-treatment.md) | ✅ |
| CC3.3 | Fraud risk considered | Anomaly detection; audit trail; cost/abuse alerts | [14](../iso27001/14-logging-monitoring-audit-policy.md) | ✅ |
| CC3.4 | Assess changes | Change management + threat models per change | [10](../iso27001/10-secure-development-and-change-management.md), [15](../iso27001/15-threat-models.md) | ✅ |

## CC4 — Monitoring Activities

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC4.1 | Ongoing/separate evaluations | Daily audit-integrity cron; anomaly; Sentry; uptime; annual internal audit | [14](../iso27001/14-logging-monitoring-audit-policy.md), [registers/internal-audit-log.md](../iso27001/registers/internal-audit-log.md) | ✅ |
| CC4.2 | Evaluate & communicate deficiencies | Corrective-actions log; management review | [registers/corrective-actions-log.md](../iso27001/registers/corrective-actions-log.md) | ✅ |

## CC5 — Control Activities

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC5.1 | Select & develop controls | SoA maps all Annex A controls | [02](../iso27001/02-statement-of-applicability.md) | ✅ |
| CC5.2 | Technology general controls | CI gates, config-as-code, env validation | [10](../iso27001/10-secure-development-and-change-management.md) | ✅ |
| CC5.3 | Deploy via policies & procedures | RUNBOOK + deploy procedure | [RUNBOOK.md](../../RUNBOOK.md) | ✅ |

## CC6 — Logical & Physical Access

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC6.1 | Logical access security (identify + authenticate) | Supabase auth + MFA; server-derived identity; UUIDs; field encryption | [08](../iso27001/08-access-control-policy.md), [09](../iso27001/09-cryptography-key-management-policy.md) | ✅ |
| CC6.2 | Registration/authorization of users | Signup gating; coach approval; admin double-gate | [08 §6](../iso27001/08-access-control-policy.md) | ✅ |
| CC6.3 | Role-based access / least privilege | RBAC in middleware; per-route auth test; step-up MFA | [08](../iso27001/08-access-control-policy.md) | ✅ |
| CC6.4 | Physical access | Inherited from Cloudflare/Supabase (carved-out) | A.7 (N/A) | ✅ (inherited) |
| CC6.5 | Discontinue access on disposal | Deletion revokes sessions; secure endpoint disposal | [08](../iso27001/08-access-control-policy.md) | ✅ |
| CC6.6 | Boundary protection | Cloudflare WAF/DDoS; HTTPS/HSTS; CORS lock; CSP nonce | [09](../iso27001/09-cryptography-key-management-policy.md), [specs/security.md](../../specs/security.md) | ✅ |
| CC6.7 | Transmission & movement of data | TLS in transit; encrypted exports; least data to vendors | [09](../iso27001/09-cryptography-key-management-policy.md) | ✅ |
| CC6.8 | Prevent/detect unauthorized software | Immutable Worker deploys; SAST; dep audit | [10](../iso27001/10-secure-development-and-change-management.md), [11](../iso27001/11-vulnerability-management-policy.md) | ✅ |

## CC7 — System Operations

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC7.1 | Detect config changes/vulns | Config-as-code; `npm audit`; Semgrep; gitleaks (all blocking) | [10](../iso27001/10-secure-development-and-change-management.md), [11](../iso27001/11-vulnerability-management-policy.md) | ✅ |
| CC7.2 | Monitor for anomalies | Anomaly detector; audit-integrity cron; Sentry; cost alerts | [14](../iso27001/14-logging-monitoring-audit-policy.md) | ✅ |
| CC7.3 | Evaluate security events | Severity scale; IC decision | [SECURITY.md §3–4](../../SECURITY.md) | ✅ |
| CC7.4 | Respond to incidents | 6-phase IR process | [12](../iso27001/12-incident-response-plan.md) | ✅ |
| CC7.5 | Recover from incidents | Recover phase + DR plan | [13](../iso27001/13-business-continuity-and-dr-plan.md) | ◑ (restore test pending) |

## CC8 — Change Management

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC8.1 | Authorize, design, test, approve, deploy changes | PR flow + blocking CI gates + migration discipline + dev/prod separation | [10](../iso27001/10-secure-development-and-change-management.md) | ✅ |

## CC9 — Risk Mitigation

| # | Criterion | Control / evidence | ISO ref | Status |
|---|---|---|---|---|
| CC9.1 | Mitigate business-disruption risk | DR/BC plan; redundancy; kill-switches | [13](../iso27001/13-business-continuity-and-dr-plan.md) | ◑ |
| CC9.2 | Manage vendor/partner risk | Supplier register + vendor risk register + DPAs + annual review | [07](../iso27001/07-supplier-security-register.md), [SOC2-03](03-vendor-risk-register.md) | ◑ (register done; review log + G-1…G-10 pending) |

---

## Availability (A1)

| # | Criterion | Control / evidence | Status |
|---|---|---|---|
| A1.1 | Capacity management | D1 size + shard-needed crons; cost alerts | ✅ |
| A1.2 | Backup, recovery, environmental protection | D1 Time Travel 30d + R2 archives + Supabase PITR; edge redundancy | ◑ (restore test pending) |
| A1.3 | Recovery testing | DR-restore test | `⚠ GAP` (CA-06 / R-08) |

## Confidentiality (C1)

| # | Criterion | Control / evidence | Status |
|---|---|---|---|
| C1.1 | Identify & maintain confidential info | Data classification + user-data registry | ✅ |
| C1.2 | Dispose of confidential info | Deletion workflow across all stores; audit log retained (documented exception) | ✅ |

---

## Summary of readiness gaps (Type II evidence-over-time)

The control **design** satisfies the applicable TSC. Outstanding for a Type II
are the **operating-effectiveness records** over the observation period:

1. Periodic privileged-access review (CC6.2/6.3) — CA-06.
2. DR restore test (CC7.5 / A1.3 / CC9.1) — CA-06 / R-08.
3. Vendor security review (CC9.2) — CA-06.
4. Security-awareness attestation (CC1.4) — CA-05.

All tracked in
[../iso27001/registers/corrective-actions-log.md](../iso27001/registers/corrective-actions-log.md).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — CC1–CC9 + A1 + C1 mapped to shared evidence. |

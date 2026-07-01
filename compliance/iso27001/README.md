# ISO/IEC 27001:2022 — Information Security Management System (ISMS)

**Organization:** Make It Compound ("Compound")
**ISMS Owner:** David Larsen (Founder / Security Lead)
**Standard:** ISO/IEC 27001:2022 (Annex A, 93 controls, 2022 revision)
**Created:** 2026-06-29 | **Doc set completed:** 2026-07-01
**Status:** Pre-certification — full ISMS documentation set authored; conformity
evidence-over-time (access review, DR test, vendor review, awareness attestation)
in progress (see the corrective-actions log).

---

## What this directory is

This is the documented **Information Security Management System** for the Make It
Compound SaaS platform. ISO 27001 certification requires two things:

1. **A management system** — documented scope, policy, risk process, and the
   mandatory clause 4–10 records (this directory).
2. **Evidence that the Annex A controls operate** — most of which already exists
   in the codebase, CI/CD pipeline, [SECURITY.md](../../SECURITY.md), and
   [RUNBOOK.md](../../RUNBOOK.md).

Every claim in these documents is grounded in **verified code/config**, not
assumption. Where a control is implemented in code, the document cites the exact
file (and where useful, the function or line). Where a control is a **gap**
(process or artifact not yet in place), it is marked **`⚠ GAP`** with a
remediation owner and target — these documents do not pretend a control exists
when it does not.

> **Verification note (2026-06-29):** the behavioural specs under `specs/` were
> last reconciled against code on 2026-06-04. These ISMS documents were written
> against the **running code/config as of 2026-06-29** and flag any drift found
> (e.g. the prod-deploy-gate comment/`if:` mismatch in
> [.github/workflows/ci.yml](../../.github/workflows/ci.yml)).

---

## Document set

| # | Document | ISO 27001 clause / Annex A | Status |
|---|---|---|---|
| — | [README.md](README.md) (this file) | Index | ✅ |
| 00 | [Information Security Policy](00-information-security-policy.md) | Cl. 5.2 / A.5.1 | ✅ |
| 01 | [ISMS Scope & Context](01-isms-scope-and-context.md) | Cl. 4 | ✅ |
| 02 | [Statement of Applicability (SoA)](02-statement-of-applicability.md) | Cl. 6.1.3(d) | ✅ |
| 03 | [Risk Assessment & Treatment Plan](03-risk-assessment-and-treatment.md) | Cl. 6.1.2 / 6.1.3 / 8.2 / 8.3 | ✅ |
| 04 | [Asset Inventory](04-asset-inventory.md) | A.5.9 | ✅ |
| 05 | [Data Classification Scheme](05-data-classification.md) | A.5.12 / A.5.13 | ✅ |
| 06 | [Records of Processing Activities (RoPA) & Privacy](06-records-of-processing-activities.md) | A.5.34 | ✅ |
| 07 | [Supplier / Sub-processor Security Register](07-supplier-security-register.md) | A.5.19–A.5.23 | ✅ |
| 08 | [Access Control Policy & Privileged Access Review](08-access-control-policy.md) | A.5.15–A.5.18 / A.8.2–A.8.5 | ◑ (access-review log pending) |
| 09 | [Cryptography & Key Management Policy](09-cryptography-key-management-policy.md) | A.8.24 | ✅ |
| 10 | [Secure Development & Change Management](10-secure-development-and-change-management.md) | A.8.25–A.8.32 | ✅ |
| 11 | [Vulnerability & Patch Management Policy](11-vulnerability-management-policy.md) | A.8.8 | ◑ (pen-test pending) |
| 12 | [Incident Response Plan](12-incident-response-plan.md) | A.5.24–A.5.28 | ✅ (companion to [SECURITY.md](../../SECURITY.md)) |
| 13 | [Business Continuity & DR Plan](13-business-continuity-and-dr-plan.md) | A.5.29–A.5.30 / A.8.13–A.8.14 | ◑ (restore test pending; companion to [RUNBOOK.md](../../RUNBOOK.md) §7) |
| 14 | [Logging, Monitoring & Audit Policy](14-logging-monitoring-audit-policy.md) | A.8.15–A.8.16 | ✅ |
| 15 | [Threat Models](15-threat-models.md) | A.5.8 / A.8.25–A.8.27 | ✅ |

### Operational registers (kept current — evidence for the auditor)

| Register | Purpose | File |
|---|---|---|
| Risk Register | Live risk log + treatment status | [03-risk-assessment-and-treatment.md](03-risk-assessment-and-treatment.md) §Register |
| Corrective Actions / Nonconformities | Clause 10.1 | [registers/corrective-actions-log.md](registers/corrective-actions-log.md) |
| Internal Audit schedule + results | Clause 9.2 | [registers/internal-audit-log.md](registers/internal-audit-log.md) |
| Management Review minutes | Clause 9.3 | [registers/management-review-log.md](registers/management-review-log.md) |
| Access Review log | A.5.18 / A.8.2 | [registers/access-review-log.md](registers/access-review-log.md) |
| DR / Backup-restore test log | A.8.13 | [registers/dr-test-log.md](registers/dr-test-log.md) |
| Key-rotation log | A.8.24 | [registers/key-rotation-log.md](registers/key-rotation-log.md) |
| Vendor review log | A.5.22 | [07-supplier-security-register.md](07-supplier-security-register.md) §Review log |

> **Register status (2026-07-01):** the corrective-actions, internal-audit, and
> management-review registers have their first entries. The **access-review**,
> **DR-test**, and **key-rotation** registers are created with the procedure
> defined but the **first cycle pending** (tracked as CA-06 in the corrective-
> actions log) — this is the honest pre-certification state, not a claim they
> have run.

## Related: SOC 2

SOC 2 shares ~80% of these controls. Rather than duplicate them, the SOC 2
readiness pack ([../soc2/](../soc2/)) maps the Trust Services Criteria
(CC1–CC9, A1, C1) to the **same evidence** documented here — see
[../soc2/02-trust-services-criteria-matrix.md](../soc2/02-trust-services-criteria-matrix.md).

---

## ISO 27001 clause 4–10 mandatory records — where each lives

ISO 27001 certification audits the **management system** (clauses 4–10), not just
Annex A. This maps each mandatory requirement to its document:

| Clause | Requirement | Where |
|---|---|---|
| 4.1–4.2 | Context, interested parties | [01-isms-scope-and-context.md](01-isms-scope-and-context.md) |
| 4.3 | ISMS scope | [01-isms-scope-and-context.md](01-isms-scope-and-context.md) §Scope |
| 5.2 | Information security policy | [00-information-security-policy.md](00-information-security-policy.md) |
| 5.3 | Roles & responsibilities | [00](00-information-security-policy.md) §Roles, [SECURITY.md](../../SECURITY.md) §2 |
| 6.1.2 | Risk assessment process | [03-risk-assessment-and-treatment.md](03-risk-assessment-and-treatment.md) §Methodology |
| 6.1.3 | Risk treatment + SoA | [02](02-statement-of-applicability.md), [03](03-risk-assessment-and-treatment.md) |
| 6.2 | Security objectives | [00](00-information-security-policy.md) §Objectives |
| 7.2–7.3 | Competence & awareness | ⚠ GAP — see [00](00-information-security-policy.md) §Awareness |
| 7.5 | Documented information control | This README + version headers on each doc |
| 8.1 | Operational planning | Deploy procedure in [CLAUDE.md](../../CLAUDE.md), [10](10-secure-development-and-change-management.md) |
| 9.1 | Monitoring & measurement | [14-logging-monitoring-audit-policy.md](14-logging-monitoring-audit-policy.md) |
| 9.2 | Internal audit | [registers/internal-audit-log.md](registers/internal-audit-log.md) |
| 9.3 | Management review | [registers/management-review-log.md](registers/management-review-log.md) |
| 10.1 | Nonconformity & corrective action | [registers/corrective-actions-log.md](registers/corrective-actions-log.md) |
| 10.2 | Continual improvement | Risk register + management review |

---

## How to maintain this ISMS

- **Review cadence:** the whole set is reviewed **at least annually** and after
  any SEV-1 incident (mirrors [SECURITY.md](../../SECURITY.md) §intro).
- **Change-coupled:** treat ISMS docs like specs — a change that alters a
  documented control updates the matching doc in the **same change** (the
  `specs/` discipline in [CLAUDE.md](../../CLAUDE.md) applies here too).
- **Single source of truth:** these documents reference the code; they do not
  duplicate it. When code and an ISMS doc disagree, the code is authoritative —
  fix the doc (and investigate why it drifted).

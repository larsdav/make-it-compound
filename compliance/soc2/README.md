# SOC 2 — Readiness Documentation

**Organization:** Make It Compound ("Compound")
**Owner:** David Larsen (Founder / Security Lead)
**Framework:** AICPA SOC 2 (Trust Services Criteria, 2017 w/ 2022 points of focus)
**Created:** 2026-07-01 | **Status:** Pre-audit — readiness documentation.

---

## What this is

Documentation to support a future **SOC 2 Type I → Type II** examination. SOC 2
and ISO 27001 share ~80% of their controls, so this directory does **not**
re-document the controls — it maps the **Trust Services Criteria (TSC)** to the
**same evidence** already described in the ISO 27001 ISMS
([../iso27001/](../iso27001/)) and the code.

| File | Purpose |
|---|---|
| [README.md](README.md) | This index. |
| [01-system-description.md](01-system-description.md) | The "system description" a SOC 2 report requires (services, boundaries, components, sub-service orgs). |
| [02-trust-services-criteria-matrix.md](02-trust-services-criteria-matrix.md) | Every applicable TSC criterion → control → evidence, cross-referenced to the ISO SoA. |
| [03-vendor-risk-register.md](03-vendor-risk-register.md) | Vendor risk register (CC9.2) — one row per third party touching Compound data: data accessed, flow direction, sensitivity tier, cited compliance posture, DPA status, sub-processors, offboarding, plus a gaps/action-items section. Companion to [ISMS-07](../iso27001/07-supplier-security-register.md). |

## Scope of criteria

- **Security (Common Criteria, CC1–CC9)** — in scope (the mandatory category).
- **Availability (A1)** — in scope (uptime is a customer expectation for a
  financial app).
- **Confidentiality (C1)** — in scope (financial + PII data).
- **Processing Integrity (PI1)** — partially addressed (transaction/billing
  correctness); can be added to an examination later.
- **Privacy (P)** — addressed via the GDPR RoPA/privacy work
  ([../iso27001/06](../iso27001/06-records-of-processing-activities.md)); not
  claimed as a formal SOC 2 Privacy examination category yet.

## Readiness gaps (same as the ISMS open items)

The control **design** is in place; the outstanding items are the **operating
evidence over time** a Type II needs — periodic access review, DR-restore test,
vendor review, and security-awareness attestation. Tracked in
[../iso27001/registers/corrective-actions-log.md](../iso27001/registers/corrective-actions-log.md)
(CA-05, CA-06).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |

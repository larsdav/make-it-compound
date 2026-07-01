# Information Security Policy

**Document:** ISMS-00 | **ISO 27001:2022:** Clause 5.2, Annex A.5.1
**Owner:** David Larsen (Founder / Security Lead)
**Approved by:** David Larsen, Founder (top management)
**Effective:** 2026-06-29 | **Last reviewed:** 2026-06-29
**Review cadence:** at least annually, and after any SEV-1 incident.

---

## 1. Purpose

This is the top-level information security policy for Make It Compound
("Compound"). It states the organization's commitment to protecting the
confidentiality, integrity, and availability (CIA) of the information it holds —
above all, **customer financial data** — and sets the direction for the
Information Security Management System (ISMS).

This policy is mandated by ISO/IEC 27001:2022 clause 5.2 and Annex A.5.1. It is
the governance layer above the operational [SECURITY.md](../../SECURITY.md)
(incident response) and the implementation rules in
[CLAUDE.md](../../CLAUDE.md) / [specs/security.md](../../specs/security.md).

## 2. Scope

This policy applies to the entire ISMS scope defined in
[01-isms-scope-and-context.md](01-isms-scope-and-context.md): the Make It
Compound SaaS platform (web app, mobile app, REST API, background workers), all
customer and operational data it processes, the cloud services it runs on, and
all personnel and sub-processors with access to that data.

## 3. Management commitment

Top management (the Founder) commits to:

- Establishing, maintaining, and continually improving the ISMS.
- Providing the resources needed to operate it.
- Integrating security into the product's development lifecycle, not bolting it
  on (evidenced by the security gates in CI — see
  [10-secure-development-and-change-management.md](10-secure-development-and-change-management.md)).
- Meeting applicable legal, regulatory, and contractual obligations (GDPR/UK
  GDPR, US state privacy + breach-notification laws, the FTC Safeguards Rule for
  financial data, and Plaid/Paddle partner obligations).
- Holding a documented management review of the ISMS at least annually
  ([registers/management-review-log.md](registers/management-review-log.md)).

## 4. Security objectives (Clause 6.2)

Measurable objectives, reviewed at each management review:

| # | Objective | Measure | Target |
|---|---|---|---|
| O1 | Protect customer financial/PII confidentiality | Confirmed data breaches | **0** per year |
| O2 | Maintain audit-trail integrity | Audit-chain integrity-check breaks (unexplained) | **0** (daily cron, [src/workers/cron/audit-integrity.ts](../../src/workers/cron/audit-integrity.ts)) |
| O3 | Patch known vulnerabilities promptly | Critical/high deps open past SLA | **0** past [SLA](11-vulnerability-management-policy.md) |
| O4 | Keep auth strong | % of active sessions MFA-eligible accounts with a factor | trend ↑; mandate enforced for privileged roles |
| O5 | Recover from data loss within target | DR restore test result vs RPO ≤ 24h / RTO ≤ 4h | tested ≥ annually, pass ([registers/dr-test-log.md](registers/dr-test-log.md)) |
| O6 | Resolve incidents quickly | SEV-1 time-to-contain; post-mortem within 5 business days | per [SECURITY.md](../../SECURITY.md) §4 |
| O7 | No secrets in source | gitleaks / secret-scan findings in CI | **0** ([.github/workflows/ci.yml](../../.github/workflows/ci.yml) `secret-scan`) |

## 5. Policy statements (the rules everyone follows)

1. **Least privilege.** Access to data and systems is granted on need-to-know.
   Admin access is double-gated (role + identity); privileged actions require
   step-up MFA. See [08-access-control-policy.md](08-access-control-policy.md).
2. **Encryption everywhere it matters.** Customer data is encrypted in transit
   (TLS) and sensitive fields are encrypted at rest (AES-256-GCM). The system
   **fails closed** in production if encryption is misconfigured. See
   [09-cryptography-key-management-policy.md](09-cryptography-key-management-policy.md).
3. **Secrets never live in code.** All secrets are Cloudflare Worker secrets /
   environment variables, validated at boot ([schemas/env.ts](../../schemas/env.ts)),
   scanned for in CI (gitleaks + Stripe-key grep gate).
4. **Everything sensitive is logged, tamper-evidently.** Auth, financial
   reads/writes, admin, coach access, billing, and legal acceptance are written
   to a hash-chained, append-only `audit_log`. See
   [14-logging-monitoring-audit-policy.md](14-logging-monitoring-audit-policy.md).
5. **Validate all input; never trust the client.** All `/api/*` input is
   Zod-validated; all D1 queries are parameterized and explicitly user-scoped
   (no implicit row-level trust). See
   [15-threat-models.md](15-threat-models.md) and `specs/security.md`.
6. **Change goes through the pipeline.** Production changes pass typecheck, lint,
   tests, `npm audit`, secret-scan, and SAST in CI before deploy. See
   [10-secure-development-and-change-management.md](10-secure-development-and-change-management.md).
7. **Privacy by design.** Data is classified, minimized, retention-bound, and
   erasable on request. See [05](05-data-classification.md) +
   [06](06-records-of-processing-activities.md).
8. **Risk-driven.** Security decisions are recorded against a maintained risk
   register; residual risk is accepted explicitly by the owner. See
   [03-risk-assessment-and-treatment.md](03-risk-assessment-and-treatment.md).
9. **Vendors are assessed.** Sub-processors handling customer data are reviewed
   for security posture and bound by a DPA. See
   [07-supplier-security-register.md](07-supplier-security-register.md) and its
   SOC 2 companion, the
   [Vendor Risk Register](../soc2/03-vendor-risk-register.md) (data-flow
   direction, cited trust pages, sub-processor chains, offboarding handling, and
   the vendor gaps/action items).
10. **Report security issues.** Internal and external parties report to
    `security@makeitcompound.com`; triage follows [SECURITY.md](../../SECURITY.md) §1.

## 6. Roles & responsibilities (Clause 5.3)

At current scale the Founder holds every role; the table below is the target
separation as the team grows (mirrors [SECURITY.md](../../SECURITY.md) §2).

| Role | ISMS responsibility |
|---|---|
| **ISMS Owner / Security Lead** (Founder) | Owns the ISMS, approves policy, accepts residual risk, chairs management review. |
| **Incident Commander** | Runs incident response (severity, containment, notification). |
| **Technical Lead** | Implements and operates the technical controls. |
| **Privacy / DPO function** | RoPA, DPAs, data-subject requests, breach notification decisions. |
| **All personnel** | Follow this policy; report incidents; complete security awareness. |

## 7. Competence & awareness (Clause 7.2–7.3)

⚠ **GAP (process):** No formal security-awareness training record exists yet.
**Remediation:** maintain a brief annual security-awareness attestation (even
for a one-person team — required evidence) and onboard each new joiner against
this policy. Track in a `registers/awareness-log.md` once a second person joins.
For now, the Founder's attestation to this policy on the Effective date above
serves as the baseline record.

## 8. Compliance & enforcement (Clause 9 / A.5.36)

- The ISMS is **internally audited** at least annually against this policy and
  the SoA ([registers/internal-audit-log.md](registers/internal-audit-log.md)).
- Nonconformities are logged and corrected
  ([registers/corrective-actions-log.md](registers/corrective-actions-log.md)).
- Violations of this policy (e.g. committing a secret, bypassing a CI gate,
  hand-editing `audit_log`) are treated as security incidents.

## 9. Exceptions

Any exception to this policy must be (a) requested in writing, (b) risk-assessed
and recorded in the risk register, and (c) approved by the ISMS Owner with an
expiry date. Undocumented exceptions are nonconformities.

## 10. Review & approval

This policy is reviewed at least annually and after any SEV-1. Material changes
are re-approved by top management.

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-06-29 | D. Larsen | Initial issue. |

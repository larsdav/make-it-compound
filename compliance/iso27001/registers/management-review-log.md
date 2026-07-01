# Management Review Log

**ISO 27001:2022 Clause 9.3** | Owner: David Larsen | Started: 2026-07-01

Top management reviews the ISMS at least annually. Each review covers the
mandatory 9.3(c) inputs: status of prior actions, changes in internal/external
issues, feedback on security performance (incidents, monitoring, objectives),
risk-assessment results, opportunities for improvement.

---

## MR-2026-01 — 2026-07-01

- **Attendees:** David Larsen (top management / ISMS Owner).
- **Prior action status:** ISMS newly established (first review).
- **Changes in context:** Paddle is now sole billing provider; Sentry + RentCast
  added as sub-processors; pre-launch (signups closed on prod).
- **Security performance vs objectives ([00 §4](../00-information-security-policy.md)):**
  O1 confirmed breaches = 0; O2 unexplained audit-chain breaks = 0 (the 2026-06-08
  break was explained + accepted); O7 secret-scan findings gating deploy = now
  actually blocking. Objectives O4/O5 not yet measured (see gaps).
- **Risk results:** register reviewed ([03](../03-risk-assessment-and-treatment.md));
  no risk ≥ 12; open items R-08, R-13, R-14.
- **Improvements decided:**
  1. Close CA-05 (awareness attestation) by 2026-07-31.
  2. Close CA-06 (access review + DR test + vendor review) by 2026-09-30.
  3. Scope an external penetration test before scale.
- **Decision:** ISMS approved to proceed toward certification readiness; residual
  risk accepted.

**Next management review:** by 2027-07-01, or after any SEV-1.

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-07-01 | Initial issue; first review recorded. |

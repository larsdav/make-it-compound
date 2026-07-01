# Corrective Actions / Nonconformities Log

**ISO 27001:2022 Clause 10.1** | Owner: David Larsen | Started: 2026-07-01

Every nonconformity (control gap, incident finding, audit finding) is logged
here with root cause, correction, and verification. Append-only in practice —
close items by filling the resolution columns, don't delete rows.

| ID | Date raised | Source | Nonconformity | Root cause | Correction | Owner | Target | Status |
|---|---|---|---|---|---|---|---|---|
| CA-01 | 2026-07-01 | Internal doc audit | CI `secret-scan` + `sast` ran but were not in `deploy-prod`/`deploy-dev` `needs:`, so they didn't block deploys (contradicted SECURITY.md §8). | Jobs added to workflow but never wired into the deploy dependency list. | Added both jobs to `needs:` on both deploy jobs; updated SECURITY.md + doc 10. | Founder | Done | ✅ Closed |
| CA-02 | 2026-07-01 | Internal doc audit | `docs/data-retention.md` described an `audit_log_archive` D1 table, 7-year hard-delete, and on-deletion anonymization — none exist in code, and anonymization would violate the append-only audit invariant. | Doc drift; aspirational model never implemented. | Rewrote the audit-retention model to the real R2-archive-forever, retained-not-anonymized behavior. | Founder | Done | ✅ Closed |
| CA-03 | 2026-07-01 | Internal doc audit | Sentry + RentCast (active personal-data processors) missing from the public sub-processor page + RoPA. | New vendors added in code without updating the published list. | Added both to the sub-processor page, RoPA ([06](../06-records-of-processing-activities.md)), and supplier register ([07](../07-supplier-security-register.md)). | Founder | Done | ✅ Closed |
| CA-04 | 2026-07-01 | Internal doc audit | Account-deletion step order in `specs/data-lifecycle-and-retention.md` was stale vs `AccountDeletionWorkflow`. | Spec not updated when the workflow steps were reordered. | Rewrote the invariant to the actual 10-step order. | Founder | Done | ✅ Closed |
| CA-05 | 2026-07-01 | ISMS bootstrap | No security-awareness training record (Clause 7.2–7.3 / A.6.3). | ISMS newly established. | Founder attestation baseline now; formal annual attestation + register at second joiner. | Founder | 2026-07-31 | ◑ Open |
| CA-06 | 2026-07-01 | ISMS bootstrap | No logged privileged-access review, DR restore test, or vendor review. | ISMS newly established. | Run + log first cycle of each. | Founder | 2026-09-30 | ◑ Open |

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-07-01 | Initial issue with the findings from the 2026-07-01 documentation audit. |

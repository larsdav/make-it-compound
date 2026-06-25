# docs/archive — historical snapshots

Point-in-time audits and one-off reports, kept for provenance only. **None of
these is current.** Each file carries a stale banner pointing at the live source
of truth (the code, `specs/`, and `docs/architecture/`). They commonly predate
the Paddle migration (Stripe removed 2026-06-16), the six-D1-DB split
(cache + notifs), and many later migrations — do not treat any fact here as
current.

| File | What it was | Dated |
|---|---|---|
| [codebase-audit-2026-06-09.md](codebase-audit-2026-06-09.md) | Full codebase audit + ERD snapshot (§1.4 apiError exemptions) | 2026-06-09 |
| [error-inventory-2026-06-09.md](error-inventory-2026-06-09.md) | Error-message constants inventory → see `lib/errors/messages.ts` | 2026-06-09 |
| [production-audit.md](production-audit.md) | Pre-launch production audit (superseded by the 06-09 one) | 2026-05-19 |
| [production-audit-2026-06-09.md](production-audit-2026-06-09.md) | Pre-launch production audit (remediation closed 2026-06-10) | 2026-06-09 |
| [legal-audit-2026-06-09.md](legal-audit-2026-06-09.md) | Legal-page audit → see `specs/marketing-content-legal.md` | 2026-06-09 |
| [gap-sprint-summary.md](gap-sprint-summary.md) | Completed-sprint gap decision record | 2026-06-09/10 |
| [tagline-update-report.md](tagline-update-report.md) | One-off tagline rollout report | 2026-06-11 |
| [accessibility-remediation.md](accessibility-remediation.md) | Closed accessibility remediation log | 2026-06-09/10 |
| [test-coverage-analysis.md](test-coverage-analysis.md) | Coverage snapshot → run `npm run test:coverage` | 2026-05-23 |
| [AUDIT_REPORT.md](AUDIT_REPORT.md) | Codebase audit report (was repo-root) | 2026-06-12 |

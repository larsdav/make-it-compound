# Incident Response Plan

**Document:** ISMS-12 | **ISO 27001:2022:** A.5.24–A.5.28
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually and after any SEV-1.

> This is the ISMS companion to [SECURITY.md](../../SECURITY.md), which is the
> operational source of truth for incident response. This document maps that
> process to the Annex A controls and must not diverge from it — when they
> disagree, SECURITY.md (and the code) win, and this doc is corrected.

---

## 1. Preparation (A.5.24)

Roles (IC / Technical Lead / Comms Lead / Scribe — all held by the Founder at
current scale; Scribe duty is non-optional), severity scale, and detection
signals are defined in [SECURITY.md §2–§4](../../SECURITY.md).

## 2. Detection & assessment (A.5.25)

Detection signals: anomaly detector, **daily audit-integrity cron**, Sentry
spikes, uptime/status alerts, cost/abuse alerts, and external reports to
`security@makeitcompound.com`. On a signal, declare severity (SEV-1/2/3, round
up when unsure), open a timeline, assign IC.

## 3. Response (A.5.26)

Six phases (full detail [SECURITY.md §4](../../SECURITY.md)):
**Detect → Preserve → Contain → Eradicate → Recover → Notify → Post-incident.**
Preserve-before-contain is mandatory (evidence collection, A.5.28) — snapshot
`audit_log` (+ `verifyAuditChain()`), `coach_access_log`, `webhook_events`, and
Workers/Sentry logs to an access-controlled store before mutating anything (D1
queries in [RUNBOOK §5](../../RUNBOOK.md)).

## 4. Notification (A.5.26)

Per [SECURITY.md §5](../../SECURITY.md): affected users without undue delay;
**GDPR supervisory authority within 72 hours** where risk to individuals;
US state windows as applicable; partners (Plaid/Paddle/Cloudflare/Supabase) per
agreement. Card-data breach on our side should be impossible (Paddle MoR).

## 5. Learning from incidents (A.5.27)

Blameless post-mortem within **5 business days**: timeline, root cause, what
detection worked, customer impact, action items with owners/dates. Filed as
tracked corrective actions
([registers/corrective-actions-log.md](registers/corrective-actions-log.md)) and
kept as audit evidence. Recorded incidents live in the
[SECURITY.md §4.8 incident log](../../SECURITY.md) (e.g. the 2026-06-08
audit-purge — where the tamper-evident control worked as designed).

## 6. Continuity linkage

Availability incidents invoke [13-business-continuity-and-dr-plan.md](13-business-continuity-and-dr-plan.md).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |

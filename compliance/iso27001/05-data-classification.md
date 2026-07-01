# Data Classification Scheme

**Document:** ISMS-05 | **ISO 27001:2022:** Annex A.5.12, A.5.13
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually.

---

## 1. Classification levels

| Level | Definition | Handling requirements |
|---|---|---|
| **Secret** | Credentials/keys that unlock other data. | Never in code; Worker secrets only; field-encrypted at rest where stored; never logged; rotate on exposure. |
| **Confidential-Financial** | Customer money data: transactions, balances, budgets, goals, debts. | Encrypted in transit; user-scoped access only (server-derived identity); excluded from client-side logging; erasable on deletion. |
| **Confidential-PII** | Personal data identifying a customer: email, name, address, household. | As above; minimized; subject to GDPR/CCPA rights. |
| **Confidential-Sensitive** | Coach session notes (HIPAA-adjacent professional records). | Field-encrypted at rest; admin bypass does NOT cross this privacy boundary. |
| **Confidential** | Audit log, sessions, billing refs. | Access-controlled; audit log is additionally append-only + tamper-evident + retained. |
| **Internal** | Operational data with low PII value (notifications, aggregate stats). | Access-controlled; standard handling. |
| **Public** | Marketing content, published blog, this is-a-SaaS metadata. | No confidentiality requirement. |

## 2. Labelling (A.5.13)

Classification is **implemented in code, not stickers**:

- **Encryption domains** in [lib/encryption.ts](../../lib/encryption.ts)
  (`plaid_access_token`, `plaid_cursor`, `account_mask`, `coaching_notes`,
  `home_value_address`) are the concrete labels for **Secret /
  Confidential-Sensitive / Confidential-PII** fields — each gets a
  domain-separated AES-256-GCM key.
- The **user-data registry**
  ([lib/lifecycle/user-data-registry.ts](../../lib/lifecycle/user-data-registry.ts))
  labels every store with its deletion + export behavior, which is how
  classification drives the erasure and portability flows.
- **Log scrubbing** ([lib/log.ts](../../lib/log.ts)) enforces that Secret and
  Confidential values are never emitted.

## 3. Handling matrix (summary)

| Level | At rest | In transit | In logs | On deletion |
|---|---|---|---|---|
| Secret | Encrypted / secret store | TLS | Never | Revoked + deleted |
| Confidential-Financial/PII | Encrypted (sensitive fields) / access-controlled | TLS | Scrubbed | Hard-deleted |
| Confidential-Sensitive | Field-encrypted | TLS | Never | Hard-deleted (either party) |
| Confidential (audit) | D1 + R2, tamper-evident | TLS | N/A (is the log) | **Retained** (see [data-retention](../../docs/data-retention.md)) |
| Internal / Public | Standard | TLS | OK | Per retention |

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |

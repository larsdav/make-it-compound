# Cryptography & Key Management Policy

**Document:** ISMS-09 | **ISO 27001:2022:** A.8.24
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually and on any cryptographic change.

---

## 1. Encryption in transit

- **TLS everywhere.** HTTPS is enforced; **HSTS** is set with a 2-year max-age,
  `includeSubDomains`, and `preload` ([next.config.ts](../../next.config.ts)).
- CSP includes `upgrade-insecure-requests`
  ([lib/csp.ts](../../lib/csp.ts)); HTTP→HTTPS is additionally handled at the
  Cloudflare edge.

## 2. Encryption at rest (field-level)

- **Algorithm: AES-256-GCM** ([lib/encryption.ts](../../lib/encryption.ts)).
- Keys are **domain-separated**: a per-field key is derived via **scrypt**
  (N=16384) with a domain salt (`make-it-compound:{domain}`), so a single leaked
  domain key does not unlock others. Derived keys are cached in-memory to avoid
  repeated scrypt cost.
- **Encrypted fields / domains:** `plaid_access_token`, `plaid_cursor`,
  `account_mask`, `coaching_notes` (incl. session notes), `home_value_address`.
- **Fail closed in production:** a missing/malformed key **throws** — plaintext
  is never stored (dev/CI bypasses via `isProduction()`). Decrypt failure on a
  sensitive domain (Plaid tokens, masks) throws; on a soft domain (notes,
  address) it logs a warning and returns the stored value.
- **Decrypted values are never logged** ([lib/log.ts](../../lib/log.ts) scrubs).

## 3. Key management & rotation

- The active key is the `DATA_ENCRYPTION_KEY` Worker secret (64 hex chars =
  256-bit). It is **server-only**, never `NEXT_PUBLIC_`, never in code.
- **Versioned rotation:** set the old value as `DATA_ENCRYPTION_KEY_V<N>`, the
  new value as `DATA_ENCRYPTION_KEY`, and bump `ENCRYPTION_KEY_VERSION`. New
  writes use the current version; old ciphertext auto-selects its version from
  the stored prefix, so historical data stays readable during rotation.
- **Rotation cadence:** target annually, and **immediately** on any suspected
  exposure or personnel change ([SECURITY.md §6](../../SECURITY.md)). Record each
  rotation in [registers/key-rotation-log.md](registers/key-rotation-log.md).

## 4. Other cryptographic uses

- **HMAC-SHA256** signs the `mic-activity` session cookie
  (`SESSION_TIMEOUT_SECRET`) and the `mic-mfa-step` step-up cookie/bearer token
  (`STEP_UP_SECRET`, user-bound as `{ts}:{userId}` so it can't be replayed
  across accounts). Both use constant-time comparison.
- **Audit chain** row hashing + daily R2 anchoring provides integrity /
  tamper-evidence (see [14](14-logging-monitoring-audit-policy.md)).
- **Password hashing** is delegated to Supabase Auth (no in-app bcrypt/argon2).
- **Webhook signatures:** Plaid `Plaid-Verification` (JWT), Paddle-Signature
  HMAC (`PADDLE_WEBHOOK_SECRET`), Resend Svix (`RESEND_WEBHOOK_SECRET`).

## 5. Standards & prohibitions

- Approved: AES-256-GCM, HMAC-SHA256, scrypt (KDF), TLS 1.2+.
- Prohibited: home-rolled ciphers; storing sensitive fields in plaintext;
  logging plaintext of any Secret/Confidential-Sensitive field; committing any
  key to source (gitleaks-gated).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |

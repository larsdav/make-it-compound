import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { isProduction } from "@/lib/prod-guard";
import { logger } from "@/lib/log";

/**
 * AES-256-GCM field-level encryption for sensitive values stored in D1.
 *
 * Key versioning + rotation:
 *
 *   Env vars: DATA_ENCRYPTION_KEY        — current (writes use this)
 *             DATA_ENCRYPTION_KEY_V1     — historical, optional
 *             DATA_ENCRYPTION_KEY_V2     — historical, optional
 *             ENCRYPTION_KEY_VERSION     — version number written by encrypt()
 *                                          (defaults to "1" if unset)
 *
 *   Ciphertext format (all hex, colon-delimited):
 *     enc:v<N>:<iv_hex>:<tag_hex>:<ciphertext_hex>
 *
 *   On READ: parse the version from the prefix, look up the matching key
 *   (DATA_ENCRYPTION_KEY_V<N>; falls back to DATA_ENCRYPTION_KEY for v1
 *   to stay back-compat with the previous single-key setup).
 *
 *   On WRITE: always use the CURRENT version. To rotate:
 *     1. Set DATA_ENCRYPTION_KEY_V1 = (old DATA_ENCRYPTION_KEY value)
 *     2. Generate new key → set DATA_ENCRYPTION_KEY = (new value) and
 *        ENCRYPTION_KEY_VERSION = "2"
 *     3. Optionally run a migration script that decrypts + re-encrypts
 *        existing values; or simply let new writes use v2 while old
 *        reads decrypt against V1 indefinitely.
 *
 * A fixed per-domain scrypt salt domain-separates coaching notes vs Plaid
 * tokens so that even if one key usage is compromised, others aren't.
 *
 * Plaintext passthrough: if no key is configured at all, the value is
 * stored as-is. Dev/CI safety hatch — production MUST set the key.
 */

const ALGORITHM = "aes-256-gcm" as const;
const PREFIX_RE = /^enc:v(\d+):/;

type Domain =
  | "coaching_notes"
  | "plaid_access_token"
  | "plaid_cursor"
  | "account_mask"
  | "home_value_address";

// Domains where a decrypt failure means a stored secret is unrecoverable.
// For these, we throw rather than silently returning corrupted ciphertext,
// so the failure surfaces immediately at the call site rather than as a
// cryptic downstream error (e.g. Plaid INVALID_ACCESS_TOKEN).
const SENSITIVE_DOMAINS = new Set<Domain>(["plaid_access_token", "plaid_cursor", "account_mask"]);

function currentVersion(): number {
  const raw = process.env.ENCRYPTION_KEY_VERSION;
  if (!raw) return 1;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/**
 * Look up the raw passphrase for a given key version.
 *
 *   v1 → DATA_ENCRYPTION_KEY_V1 OR DATA_ENCRYPTION_KEY (back-compat)
 *   v2 → DATA_ENCRYPTION_KEY_V2 OR (if version === current) DATA_ENCRYPTION_KEY
 *   …
 */
function lookupRawKey(version: number): string | null {
  const versioned = process.env[`DATA_ENCRYPTION_KEY_V${version}`];
  if (versioned) return versioned;
  // The CURRENT version always falls back to the un-versioned env var.
  if (version === currentVersion()) {
    return process.env.DATA_ENCRYPTION_KEY ?? null;
  }
  // v1 also falls back to DATA_ENCRYPTION_KEY for back-compat with the
  // pre-rotation setup, even if the current version is higher.
  if (version === 1) {
    return process.env.DATA_ENCRYPTION_KEY ?? null;
  }
  return null;
}

// Memoized derived keys. Env vars are immutable for the lifetime of a worker
// isolate, so caching is sound — and scrypt at N=16384 is milliseconds of
// pure CPU per call, a real tax on the CPU-bound worker (e.g. a Plaid sync
// decrypting token + cursor for several items). The raw passphrase is part
// of the cache key so a changed env var (tests) can never serve a stale key.
const derivedKeyCache = new Map<string, Buffer>();

/** Derive a domain-specific 256-bit key for the given key version. */
function deriveKey(domain: Domain, version: number): Buffer | null {
  const raw = lookupRawKey(version);
  if (!raw) return null;
  const cacheKey = `${domain}:${version}:${raw}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;
  // scrypt with a domain-specific salt — each domain gets a distinct derived key.
  // N=16384 is intentionally low: this is called per-field at request time, not
  // for password hashing. The randomness comes from the env var, not scrypt.
  const key = scryptSync(raw, `make-it-compound:${domain}`, 32, { N: 16384 });
  derivedKeyCache.set(cacheKey, key);
  return key;
}

export function encrypt(plaintext: string, domain: Domain): string {
  if (!plaintext) return plaintext;
  const version = currentVersion();
  const key = deriveKey(domain, version);
  if (!key) {
    // Fail closed in production: never silently persist a sensitive value
    // (Plaid token, account mask, session note) as plaintext just because the
    // key env var is missing or malformed. Dev/CI keep the passthrough so
    // tests and local runs don't require a key.
    if (isProduction()) {
      throw new Error(
        `DATA_ENCRYPTION_KEY is not configured — refusing to store '${domain}' value as plaintext in production.`,
      );
    }
    return plaintext; // dev/test only — no key configured
  }

  const iv = randomBytes(12); // 96-bit IV for GCM
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag(); // 128-bit auth tag

  return `enc:v${version}:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decrypt(stored: string, domain: Domain): string {
  if (!stored) return stored;
  const versionMatch = stored.match(PREFIX_RE);
  if (!versionMatch) return stored; // plaintext — return as-is

  const version = parseInt(versionMatch[1]!, 10);
  const key = deriveKey(domain, version);
  if (!key) return stored; // key for this version not configured — return raw

  try {
    // Format: enc:v<N>:<iv>:<tag>:<ct>  — split gives ["enc", "v<N>", iv, tag, ct]
    const parts = stored.split(":");
    const ivHex = parts[2];
    const tagHex = parts[3];
    const ctHex = parts[4];
    if (!ivHex || !tagHex || !ctHex) return stored;

    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const ct = Buffer.from(ctHex, "hex");

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(ct).toString("utf8") + decipher.final("utf8");
  } catch (err) {
    // The value carried a valid `enc:v<N>:` prefix and we had a key for that
    // version, yet decryption failed (wrong key, corrupt/tampered ciphertext,
    // or auth-tag mismatch). Always log so monitoring can detect key drift or
    // data corruption.
    logger.warn("decrypt_failed", {
      domain,
      version,
      reason: err instanceof Error ? err.name : "unknown",
    });
    // For sensitive domains (Plaid tokens, account masks) a silent fallback is
    // worse than an immediate failure — returning corrupted ciphertext causes a
    // cryptic downstream error (Plaid INVALID_ACCESS_TOKEN) far from the root
    // cause. Throw so callers fail fast and the error reaches Sentry.
    if (SENSITIVE_DOMAINS.has(domain)) {
      throw new Error(`decrypt_failed: ${domain} v${version} — key mismatch or data corruption`);
    }
    return stored;
  }
}

export function isEncrypted(value: string): boolean {
  return PREFIX_RE.test(value);
}

// ── Domain-specific convenience wrappers ─────────────────────────────────────
// These give call sites a clear name without having to remember the domain string.

export const encryptPlaidAccessToken = (v: string) => encrypt(v, "plaid_access_token");
export const decryptPlaidAccessToken = (v: string) => decrypt(v, "plaid_access_token");

/**
 * Decrypt a Plaid access token that may be stored in either of two formats:
 *   • New (since /api/plaid/exchange refactor): `enc:v<N>:...` stored directly.
 *   • Legacy: hex-encoded UTF-8 wrapping of the `enc:v<N>:...` string.
 * Detection is by the `enc:v<N>:` prefix — never a valid hex string. We match
 * ANY version (not just v1) so that rotating ENCRYPTION_KEY_VERSION to v2+
 * doesn't make freshly-stored `enc:v2:...` tokens look like legacy hex and
 * get corrupted by Buffer.from(raw, "hex").
 *
 * Consolidates a snippet that was duplicated in lib/plaid/sync.ts and
 * lib/plaid/revoke.ts. If a new storage format is added, update here once.
 */
export function decryptStoredPlaidAccessToken(raw: string): string {
  if (!raw) return raw;

  // New format: `enc:v<N>:...` stored directly.
  if (PREFIX_RE.test(raw)) return decryptPlaidAccessToken(raw);

  // A real, UNencrypted Plaid token — dev/CI plaintext passthrough (encrypt()
  // returns plaintext when no key is configured), or a value that was never
  // encrypted — must NOT be fed to Buffer.from(_, "hex"). Hex-decoding
  // "access-sandbox-..." silently truncates at the first non-hex char and
  // mangles the token into garbage, surfacing downstream as Plaid
  // INVALID_ACCESS_TOKEN "invalid format". Pass it through untouched.
  if (raw.startsWith("access-")) return raw;

  // Legacy format: hex-encoded UTF-8 wrapping of an `enc:v<N>:...` string.
  // Only treat the value as legacy-hex if decoding actually yields that
  // prefix; otherwise it isn't legacy-wrapped, so return it as-is rather than
  // handing Plaid a mangled string.
  const decoded = Buffer.from(raw, "hex").toString("utf8");
  if (PREFIX_RE.test(decoded)) return decryptPlaidAccessToken(decoded);

  return raw;
}

export const encryptPlaidCursor = (v: string) => encrypt(v, "plaid_cursor");
export const decryptPlaidCursor = (v: string) => decrypt(v, "plaid_cursor");

export const encryptAccountMask = (v: string) => encrypt(v, "account_mask");
export const decryptAccountMask = (v: string) => decrypt(v, "account_mask");

export const encryptNote = (v: string) => encrypt(v, "coaching_notes");
export const decryptNote = (v: string) => decrypt(v, "coaching_notes");

// Home-value integration — the property address a user attaches for AVM
// valuation. PII (a residential address), so encrypted at rest, but NOT a
// credential: a decrypt failure should degrade (hide the address) rather than
// throw mid net-worth read, so it stays OUT of SENSITIVE_DOMAINS above.
export const encryptHomeValueAddress = (v: string) => encrypt(v, "home_value_address");
export const decryptHomeValueAddress = (v: string) => decrypt(v, "home_value_address");

// Compound for Coaches — session notes (coach-private journal entries).
// Same crypto + domain as the legacy admin coaching_notes so we share key
// schedule. Distinct export name keeps call sites self-documenting.
export const encryptSessionNote = (v: string) => encrypt(v, "coaching_notes");
export const decryptSessionNote = (v: string) => decrypt(v, "coaching_notes");

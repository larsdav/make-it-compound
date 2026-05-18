import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/**
 * AES-256-GCM field-level encryption for sensitive values stored in Supabase.
 *
 * Single env var: DATA_ENCRYPTION_KEY (a strong random passphrase, min 32 chars).
 * A fixed per-domain scrypt salt domain-separates coaching notes vs Plaid tokens
 * so that even if one key usage is compromised, others aren't affected.
 *
 * Ciphertext format (all hex, colon-delimited):
 *   enc:v1:<iv_hex>:<tag_hex>:<ciphertext_hex>
 *
 * Plaintext passthrough: if DATA_ENCRYPTION_KEY is not set the value is stored
 * as-is and returned as-is. This lets the app run in dev/CI without key config.
 * In production the key MUST be set — add a startup assertion if needed.
 */

const ALGORITHM = "aes-256-gcm" as const;
const PREFIX = "enc:v1:";

type Domain = "coaching_notes" | "plaid_access_token" | "plaid_cursor" | "account_mask";

function deriveKey(domain: Domain): Buffer | null {
  const raw = process.env.DATA_ENCRYPTION_KEY;
  if (!raw) return null;
  // scrypt with a domain-specific salt — each domain gets a distinct derived key.
  // N=16384 is intentionally low: this is called per-field at request time, not
  // for password hashing. The randomness comes from DATA_ENCRYPTION_KEY, not scrypt.
  return scryptSync(raw, `make-it-compound:${domain}`, 32, { N: 16384 });
}

export function encrypt(plaintext: string, domain: Domain): string {
  if (!plaintext) return plaintext;
  const key = deriveKey(domain);
  if (!key) return plaintext; // no key configured — store plaintext

  const iv = randomBytes(12); // 96-bit IV for GCM
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag(); // 128-bit auth tag

  return `${PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decrypt(stored: string, domain: Domain): string {
  if (!stored || !stored.startsWith(PREFIX)) return stored; // plaintext — return as-is

  const key = deriveKey(domain);
  if (!key) return stored; // key not configured — return raw

  try {
    // Format: enc:v1:<iv>:<tag>:<ct>  — split gives ["enc", "v1", iv, tag, ct]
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
  } catch {
    // Wrong key, corrupt ciphertext, or format mismatch — return raw value so
    // callers can decide whether to surface an error or degrade gracefully.
    return stored;
  }
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

// ── Domain-specific convenience wrappers ─────────────────────────────────────
// These give call sites a clear name without having to remember the domain string.

export const encryptPlaidAccessToken = (v: string) => encrypt(v, "plaid_access_token");
export const decryptPlaidAccessToken = (v: string) => decrypt(v, "plaid_access_token");

export const encryptPlaidCursor = (v: string) => encrypt(v, "plaid_cursor");
export const decryptPlaidCursor = (v: string) => decrypt(v, "plaid_cursor");

export const encryptAccountMask = (v: string) => encrypt(v, "account_mask");
export const decryptAccountMask = (v: string) => decrypt(v, "account_mask");

export const encryptNote = (v: string) => encrypt(v, "coaching_notes");
export const decryptNote = (v: string) => decrypt(v, "coaching_notes");

// Compound for Coaches — session notes (coach-private journal entries).
// Same crypto + domain as the legacy admin coaching_notes so we share key
// schedule. Distinct export name keeps call sites self-documenting.
export const encryptSessionNote = (v: string) => encrypt(v, "coaching_notes");
export const decryptSessionNote = (v: string) => decrypt(v, "coaching_notes");

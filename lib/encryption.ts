import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const PREFIX = "enc:v1:"; // marks encrypted values so we can detect them

function getKey(): Buffer | null {
  const raw = process.env.COACHING_NOTES_KEY;
  if (!raw) return null;
  // Derive a 32-byte key from the passphrase using scrypt with a fixed salt.
  // The salt doesn't need to be secret — it just domain-separates this key derivation.
  return scryptSync(raw, "make-it-compound-notes", 32);
}

export function encryptNote(plaintext: string): string {
  const key = getKey();
  if (!key) return plaintext; // no key configured — store plaintext

  const iv = randomBytes(12); // 96-bit IV for GCM
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  // Format: enc:v1:<iv_hex>:<tag_hex>:<ciphertext_hex>
  return `${PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptNote(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored; // plaintext — return as-is

  const key = getKey();
  if (!key) return stored; // key not configured — return raw (won't be readable but won't crash)

  try {
    const [, , ivHex, tagHex, ctHex] = stored.split(":");
    if (!ivHex || !tagHex || !ctHex) return stored;

    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const ct = Buffer.from(ctHex, "hex");

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(ct).toString("utf8") + decipher.final("utf8");
  } catch {
    // Wrong key, corrupt data, or format mismatch — return raw value
    return stored;
  }
}

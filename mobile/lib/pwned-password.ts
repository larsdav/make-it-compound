import * as Crypto from "expo-crypto";

/**
 * Have I Been Pwned "Pwned Passwords" check via the k-anonymity range API.
 * Only the first 5 hex chars of the password's SHA-1 ever leave the device
 * (https://api.pwnedpasswords.com/range/<prefix>); the full hash and the
 * password itself are never transmitted.
 *
 * FAIL-OPEN: any network/parse error or timeout resolves to `false` so a HIBP
 * outage never blocks setting a password. Mirror of web
 * lib/auth/pwned-password.ts (SHA-1 here is via expo-crypto, not SubtleCrypto).
 */

/** User-facing rejection copy when a new password is found in a breach. */
export const BREACHED_PASSWORD_MESSAGE =
  "That password has appeared in a known data breach. Please choose a different one.";

/** True only when the password is KNOWN-breached; false on clean OR any error. */
export async function isPasswordPwned(password: string): Promise<boolean> {
  if (process.env.NODE_ENV === "test") return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const hash = (
      await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA1, password)
    ).toUpperCase();
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "Add-Padding": "true" },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const text = await res.text();
    for (const line of text.split("\n")) {
      const [hashSuffix, count] = line.trim().split(":");
      if (hashSuffix === suffix && Number(count) > 0) return true;
    }
    return false;
  } catch {
    return false; // fail open — never block a password set on a HIBP hiccup
  } finally {
    clearTimeout(timer);
  }
}

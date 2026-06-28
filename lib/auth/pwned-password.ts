/**
 * Have I Been Pwned "Pwned Passwords" check via the k-anonymity range API.
 * Only the first 5 hex chars of the password's SHA-1 ever leave the server
 * (https://api.pwnedpasswords.com/range/<prefix>); the full hash and the
 * password itself are never transmitted.
 *
 * FAIL-OPEN: any network/parse error or timeout resolves to `false` (treated
 * as not-breached) so a HIBP outage can never block a legitimate password set.
 * This is an additive layer on top of accountPasswordSchema, not a hard gate.
 *
 * Mirror: mobile/lib/pwned-password.ts (identical logic, SHA-1 via expo-crypto).
 */

/** User-facing rejection copy when a new password is found in a breach. */
export const BREACHED_PASSWORD_MESSAGE =
  "That password has appeared in a known data breach. Please choose a different one.";

async function sha1HexUpper(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/** True only when the password is KNOWN-breached; false on clean OR any error. */
export async function isPasswordPwned(password: string): Promise<boolean> {
  // Skip the real network call (and SubtleCrypto) under jest.
  if (process.env.NODE_ENV === "test") return false;
  try {
    const hash = await sha1HexUpper(password);
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      // Add-Padding returns decoy entries (count 0) so the response size can't
      // hint at the prefix's real hit count — extra k-anonymity.
      headers: { "Add-Padding": "true" },
      signal: AbortSignal.timeout(2500),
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
  }
}

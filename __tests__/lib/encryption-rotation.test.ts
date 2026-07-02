/**
 * Encryption key-rotation round-trip (from the audit's test-coverage
 * section, docs/production-readiness-audit-2026-07-01.md §4):
 * "no encryption key-rotation test (a rotation bug would brick every Plaid
 * token silently)."
 *
 * Uses lib/encryption.ts's REAL exports (imported directly — this module is
 * stable, not on this session's in-flux list) to simulate an actual
 * production key rotation exactly as lib/encryption.ts's own module doc
 * describes it:
 *   1. Set DATA_ENCRYPTION_KEY_V1 = the OLD DATA_ENCRYPTION_KEY value.
 *   2. Set DATA_ENCRYPTION_KEY = the NEW value, ENCRYPTION_KEY_VERSION = "2".
 *   3. New encrypts carry the v2 prefix; OLD v1-prefixed stored values must
 *      still decrypt (against the now-only-versioned V1 key), so a rotation
 *      never bricks previously-encrypted data (Plaid access tokens above all
 *      — the audit's specific worry).
 *
 * Complements (does not duplicate) __tests__/lib/encryption.test.ts, which
 * covers the SINGLE-key case (encrypt/decrypt, tamper handling, fail-closed
 * in prod, the domain wrappers) but has zero multi-version/rotation coverage
 * — no test there ever sets DATA_ENCRYPTION_KEY_V2 or ENCRYPTION_KEY_VERSION.
 */
import {
  encrypt,
  decrypt,
  decryptStoredPlaidAccessToken,
  encryptPlaidAccessToken,
} from "@/lib/encryption";

const V1_KEY = "the-original-v1-passphrase-before-rotation-abc123";
const V2_KEY = "a-brand-new-v2-passphrase-after-rotation-xyz789";

// lib/encryption.ts's derivedKeyCache keys on `${domain}:${version}:${raw}` —
// the raw passphrase is PART of the cache key (confirmed by reading the
// module before relying on it here), so switching env vars between tests
// can never serve a stale key for a DIFFERENT raw value. No manual cache
// reset is needed between test cases.

function clearEncryptionEnv() {
  delete process.env.DATA_ENCRYPTION_KEY;
  delete process.env.DATA_ENCRYPTION_KEY_V1;
  delete process.env.DATA_ENCRYPTION_KEY_V2;
  delete process.env.ENCRYPTION_KEY_VERSION;
}

afterEach(() => {
  clearEncryptionEnv();
});

describe("key rotation V1 -> V2 (lib/encryption.ts's documented rotation procedure)", () => {
  function rotateToV2() {
    // Step 1: preserve the old key under its own version slot.
    process.env.DATA_ENCRYPTION_KEY_V1 = V1_KEY;
    // Step 2: the CURRENT key becomes the new value, current version bumps.
    process.env.DATA_ENCRYPTION_KEY = V2_KEY;
    process.env.ENCRYPTION_KEY_VERSION = "2";
  }

  it("before rotation: encrypt() produces v1-prefixed ciphertext", () => {
    process.env.DATA_ENCRYPTION_KEY = V1_KEY;
    const ciphertext = encrypt("pre-rotation-secret", "plaid_access_token");
    expect(ciphertext.startsWith("enc:v1:")).toBe(true);
  });

  it("after rotation: NEW encrypts carry the v2 prefix", () => {
    rotateToV2();
    const ciphertext = encrypt("post-rotation-secret", "plaid_access_token");
    expect(ciphertext.startsWith("enc:v2:")).toBe(true);
  });

  it("after rotation: a value encrypted under v2 round-trips via decrypt()", () => {
    rotateToV2();
    const plaintext = "fresh access token minted after rotation";
    const ciphertext = encrypt(plaintext, "plaid_access_token");
    expect(decrypt(ciphertext, "plaid_access_token")).toBe(plaintext);
  });

  it("after rotation: an OLD v1-encrypted value (from before rotation) still decrypts correctly", () => {
    // Encrypt BEFORE rotation, under the original key.
    process.env.DATA_ENCRYPTION_KEY = V1_KEY;
    const plaintext = "access-sandbox-existing-token-encrypted-before-rotation";
    const v1Ciphertext = encrypt(plaintext, "plaid_access_token");
    expect(v1Ciphertext.startsWith("enc:v1:")).toBe(true);

    // Now rotate.
    rotateToV2();

    // The OLD stored ciphertext must still decrypt — this is the entire
    // point of key rotation support: existing encrypted rows (Plaid access
    // tokens, account masks, coaching notes) are not re-encrypted in place,
    // so decrypt() must resolve v1 against DATA_ENCRYPTION_KEY_V1 forever.
    expect(decrypt(v1Ciphertext, "plaid_access_token")).toBe(plaintext);
  });

  it("decryptStoredPlaidAccessToken resolves BOTH a v1-prefixed and a v2-prefixed stored token after rotation", () => {
    // Simulates the real-world mixed state immediately after a rotation:
    // the D1 `plaid_items.access_token_encrypted` column has a MIX of
    // rows — some encrypted before rotation (v1), some encrypted after
    // (v2, e.g. a fresh /api/plaid/exchange during the rotation window).
    process.env.DATA_ENCRYPTION_KEY = V1_KEY;
    const oldToken = "access-sandbox-11111111-old-token-pre-rotation";
    const storedV1 = encryptPlaidAccessToken(oldToken);
    expect(storedV1.startsWith("enc:v1:")).toBe(true);

    rotateToV2();
    const newToken = "access-sandbox-22222222-new-token-post-rotation";
    const storedV2 = encryptPlaidAccessToken(newToken);
    expect(storedV2.startsWith("enc:v2:")).toBe(true);

    // Both must decrypt correctly while V1/V2 keys are simultaneously
    // configured (the documented steady state during/after a rotation) —
    // this is the exact scenario a rotation bug would silently corrupt,
    // per the audit's "would brick every Plaid token silently" worry.
    expect(decryptStoredPlaidAccessToken(storedV1)).toBe(oldToken);
    expect(decryptStoredPlaidAccessToken(storedV2)).toBe(newToken);
  });

  it("decryptStoredPlaidAccessToken also resolves a LEGACY hex-wrapped v1 token after rotation to v2", () => {
    // decryptStoredPlaidAccessToken's own doc describes a legacy on-disk
    // format: hex-encoded UTF-8 wrapping of the `enc:v<N>:...` string. A
    // token stored in that legacy shape BEFORE any rotation ever happened
    // must still resolve correctly once the app has moved on to v2 for new
    // writes — rotation must not retroactively break the legacy-format
    // detection path either.
    process.env.DATA_ENCRYPTION_KEY = V1_KEY;
    const legacyToken = "access-sandbox-33333333-legacy-hex-wrapped";
    const v1Stored = encryptPlaidAccessToken(legacyToken);
    const legacyHexWrapped = Buffer.from(v1Stored, "utf8").toString("hex");

    rotateToV2();
    expect(decryptStoredPlaidAccessToken(legacyHexWrapped)).toBe(legacyToken);
  });

  it("a v2 ciphertext is NEVER mistaken for the legacy hex-wrapped format (the exact bug decryptStoredPlaidAccessToken guards against)", () => {
    // decryptStoredPlaidAccessToken's own comment: detection must work for
    // ANY version, "so that rotating ENCRYPTION_KEY_VERSION to v2+ doesn't
    // make freshly-stored enc:v2:... tokens look like legacy hex and get
    // corrupted by Buffer.from(raw, 'hex')." This directly exercises that.
    rotateToV2();
    const token = "access-sandbox-44444444-post-rotation-direct-store";
    const storedV2 = encryptPlaidAccessToken(token);
    // storedV2 begins "enc:v2:" — must be detected as the DIRECT (non-hex)
    // format, not run through Buffer.from(_, "hex") first.
    expect(decryptStoredPlaidAccessToken(storedV2)).toBe(token);
  });

  it("rotating a SECOND time (v2 -> v3) still resolves v1, v2, AND v3 ciphertext simultaneously", () => {
    // Confirms the rotation mechanism generalizes past a single hop — the
    // audit's worry is any rotation bricking OLDER tokens, and multi-hop
    // rotation (a key compromised twice, or periodic rotation policy) is a
    // realistic future case the fix must already handle correctly.
    process.env.DATA_ENCRYPTION_KEY = V1_KEY;
    const v1Ciphertext = encrypt("v1-era-secret", "plaid_access_token");

    process.env.DATA_ENCRYPTION_KEY_V1 = V1_KEY;
    process.env.DATA_ENCRYPTION_KEY = V2_KEY;
    process.env.ENCRYPTION_KEY_VERSION = "2";
    const v2Ciphertext = encrypt("v2-era-secret", "plaid_access_token");

    // Second rotation: v2 becomes historical, v3 becomes current.
    process.env.DATA_ENCRYPTION_KEY_V2 = V2_KEY;
    const V3_KEY = "yet-another-new-passphrase-for-third-rotation-999";
    process.env.DATA_ENCRYPTION_KEY = V3_KEY;
    process.env.ENCRYPTION_KEY_VERSION = "3";
    const v3Ciphertext = encrypt("v3-era-secret", "plaid_access_token");

    expect(v1Ciphertext.startsWith("enc:v1:")).toBe(true);
    expect(v2Ciphertext.startsWith("enc:v2:")).toBe(true);
    expect(v3Ciphertext.startsWith("enc:v3:")).toBe(true);

    expect(decrypt(v1Ciphertext, "plaid_access_token")).toBe("v1-era-secret");
    expect(decrypt(v2Ciphertext, "plaid_access_token")).toBe("v2-era-secret");
    expect(decrypt(v3Ciphertext, "plaid_access_token")).toBe("v3-era-secret");
  });

  it("rotation is domain-independent: an account_mask value rotates the same way as a plaid_access_token", () => {
    // The rotation mechanism (currentVersion/lookupRawKey) is shared across
    // all domains — spot-check a second domain so this suite isn't
    // accidentally over-fit to plaid_access_token's specific SENSITIVE_DOMAINS
    // throw-on-failure behavior.
    process.env.DATA_ENCRYPTION_KEY = V1_KEY;
    const v1Mask = encrypt("4242", "account_mask");

    rotateToV2();
    expect(decrypt(v1Mask, "account_mask")).toBe("4242");
    const v2Mask = encrypt("9999", "account_mask");
    expect(v2Mask.startsWith("enc:v2:")).toBe(true);
    expect(decrypt(v2Mask, "account_mask")).toBe("9999");
  });
});

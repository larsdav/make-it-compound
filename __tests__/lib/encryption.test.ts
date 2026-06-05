import {
  encrypt,
  decrypt,
  isEncrypted,
  encryptPlaidAccessToken,
  decryptPlaidAccessToken,
  encryptPlaidCursor,
  decryptPlaidCursor,
  encryptAccountMask,
  decryptAccountMask,
  encryptNote,
  decryptNote,
  decryptStoredPlaidAccessToken,
} from "@/lib/encryption";

const PLAINTEXT = "super-secret-value-123";
const KEY = "a-sufficiently-long-test-passphrase-for-aes256";

beforeEach(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
});

afterEach(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
});

describe("encrypt / decrypt round-trip", () => {
  const domains = ["coaching_notes", "plaid_access_token", "plaid_cursor", "account_mask"] as const;

  for (const domain of domains) {
    it(`round-trips correctly for domain: ${domain}`, () => {
      const ciphertext = encrypt(PLAINTEXT, domain);
      expect(ciphertext).not.toBe(PLAINTEXT);
      expect(ciphertext.startsWith("enc:v1:")).toBe(true);
      expect(decrypt(ciphertext, domain)).toBe(PLAINTEXT);
    });

    it(`produces different ciphertext on each call for domain: ${domain}`, () => {
      const c1 = encrypt(PLAINTEXT, domain);
      const c2 = encrypt(PLAINTEXT, domain);
      expect(c1).not.toBe(c2); // random IV means each call differs
    });
  }

  it("domain keys are distinct — cross-domain decrypt throws for sensitive domains", () => {
    const ciphertext = encrypt(PLAINTEXT, "coaching_notes");
    // Decrypting with the wrong domain key fails auth-tag verification.
    // For sensitive domains (plaid_access_token) we throw immediately rather
    // than returning corrupted ciphertext, so the failure surfaces at the
    // call site rather than as a cryptic downstream error.
    expect(() => decrypt(ciphertext, "plaid_access_token")).toThrow("decrypt_failed");
  });

  it("domain keys are distinct — cross-domain decrypt returns stored value for non-sensitive domains", () => {
    const ciphertext = encrypt(PLAINTEXT, "plaid_access_token");
    // coaching_notes is not in SENSITIVE_DOMAINS, so it returns the raw ciphertext
    // rather than throwing, allowing graceful degradation for notes.
    const result = decrypt(ciphertext, "coaching_notes");
    expect(result).not.toBe(PLAINTEXT);
  });
});

describe("plaintext passthrough when key is absent", () => {
  beforeEach(() => {
    delete process.env.DATA_ENCRYPTION_KEY;
  });

  it("encrypt returns the original string", () => {
    expect(encrypt(PLAINTEXT, "account_mask")).toBe(PLAINTEXT);
  });

  it("decrypt returns stored value as-is when it is not an enc:v1: value", () => {
    expect(decrypt(PLAINTEXT, "account_mask")).toBe(PLAINTEXT);
  });

  it("decrypt returns raw ciphertext when key is absent", () => {
    // Re-set key temporarily to produce a real ciphertext, then remove key
    process.env.DATA_ENCRYPTION_KEY = KEY;
    const ciphertext = encrypt(PLAINTEXT, "account_mask");
    delete process.env.DATA_ENCRYPTION_KEY;
    // Without the key, decrypt gives back the raw ciphertext
    expect(decrypt(ciphertext, "account_mask")).toBe(ciphertext);
  });
});

describe("fail-closed in production when key is absent", () => {
  // @types/node types NODE_ENV as a readonly literal — cast through a plain
  // record to mutate it for the test.
  const env = process.env as Record<string, string | undefined>;
  const ORIGINAL_NODE_ENV = env.NODE_ENV;

  afterEach(() => {
    // jest sets NODE_ENV=test; restore it after mutating.
    env.NODE_ENV = ORIGINAL_NODE_ENV;
  });

  it("encrypt throws rather than persisting plaintext", () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    env.NODE_ENV = "production";
    expect(() => encrypt(PLAINTEXT, "plaid_access_token")).toThrow(/DATA_ENCRYPTION_KEY/);
  });

  it("decrypt still returns the raw value (read path stays lenient)", () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    env.NODE_ENV = "production";
    // Read path must not throw — a missing key on read degrades gracefully so
    // a key-rotation gap doesn't 500 every page; only the WRITE path is hard.
    expect(decrypt(PLAINTEXT, "account_mask")).toBe(PLAINTEXT);
  });
});

describe("isEncrypted", () => {
  it("returns true for enc:v1: prefixed values", () => {
    const ciphertext = encrypt(PLAINTEXT, "account_mask");
    expect(isEncrypted(ciphertext)).toBe(true);
  });

  it("returns false for plaintext", () => {
    expect(isEncrypted(PLAINTEXT)).toBe(false);
    expect(isEncrypted("")).toBe(false);
    // Bogus version field — not a valid prefix
    expect(isEncrypted("enc:vX:not-a-version")).toBe(false);
  });

  it("recognizes any numeric version prefix (multi-version rotation support)", () => {
    expect(isEncrypted("enc:v1:foo")).toBe(true);
    expect(isEncrypted("enc:v2:foo")).toBe(true);
    expect(isEncrypted("enc:v42:foo")).toBe(true);
  });
});

describe("tampered ciphertext", () => {
  it("returns the raw stored value when ciphertext is corrupted", () => {
    const ciphertext = encrypt(PLAINTEXT, "coaching_notes");
    const tampered = ciphertext.slice(0, -4) + "xxxx";
    // Tampered auth tag causes decryption to fail — raw value returned
    expect(decrypt(tampered, "coaching_notes")).toBe(tampered);
  });
});

describe("empty / falsy input", () => {
  it("encrypt returns empty string for empty input", () => {
    expect(encrypt("", "account_mask")).toBe("");
  });

  it("decrypt returns empty string for empty input", () => {
    expect(decrypt("", "account_mask")).toBe("");
  });
});

describe("domain-specific convenience wrappers", () => {
  it("encryptPlaidAccessToken / decryptPlaidAccessToken", () => {
    const ct = encryptPlaidAccessToken(PLAINTEXT);
    expect(decryptPlaidAccessToken(ct)).toBe(PLAINTEXT);
  });

  it("encryptPlaidCursor / decryptPlaidCursor", () => {
    const ct = encryptPlaidCursor(PLAINTEXT);
    expect(decryptPlaidCursor(ct)).toBe(PLAINTEXT);
  });

  it("encryptAccountMask / decryptAccountMask", () => {
    const ct = encryptAccountMask("1234");
    expect(decryptAccountMask(ct)).toBe("1234");
  });

  it("encryptNote / decryptNote", () => {
    const ct = encryptNote("client has 3 kids and $40k in CC debt");
    expect(decryptNote(ct)).toBe("client has 3 kids and $40k in CC debt");
  });
});

describe("decryptStoredPlaidAccessToken", () => {
  const TOKEN = "access-sandbox-11111111-2222-3333-4444-555555555555";

  it("decrypts a directly-stored enc:v<N>: token (current format)", () => {
    const stored = encryptPlaidAccessToken(TOKEN);
    expect(stored.startsWith("enc:v1:")).toBe(true);
    expect(decryptStoredPlaidAccessToken(stored)).toBe(TOKEN);
  });

  it("decrypts a legacy hex-wrapped enc:v<N>: token", () => {
    const stored = encryptPlaidAccessToken(TOKEN);
    const legacy = Buffer.from(stored, "utf8").toString("hex");
    expect(decryptStoredPlaidAccessToken(legacy)).toBe(TOKEN);
  });

  it("passes a plaintext access- token through untouched (no hex-mangling)", () => {
    // The regression this guards: when no key was configured at exchange time
    // the token is stored as plaintext. The old code ran Buffer.from(_, "hex")
    // on it and corrupted it into garbage -> Plaid INVALID_ACCESS_TOKEN.
    expect(decryptStoredPlaidAccessToken(TOKEN)).toBe(TOKEN);
  });

  it("returns a non-hex, non-enc value as-is rather than mangling it", () => {
    expect(decryptStoredPlaidAccessToken("not hex! @#$")).toBe("not hex! @#$");
  });

  it("returns empty string for empty input", () => {
    expect(decryptStoredPlaidAccessToken("")).toBe("");
  });
});

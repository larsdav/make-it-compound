/**
 * Web Push crypto — structural tests for the VAPID JWT + RFC 8291 payload
 * encryption. We can't assert ciphertext byte-for-byte without a fixed RNG,
 * but we can verify the framing the spec mandates (and that every step runs on
 * the same WebCrypto surface the Workers runtime provides).
 */

import {
  b64urlToBytes,
  bytesToB64url,
  buildVapidJwt,
  encryptPayload,
  type VapidKeys,
} from "@/lib/push/web-push";

// The keypair generated for this repo (public key committed to wrangler.jsonc).
const VAPID: VapidKeys = {
  subject:    "mailto:hello@makeitcompound.com",
  publicKey:  "BB_tvQ1h4ZEwTEmmcaaieQMhDowqGk_R-fX1gXlWIw4kbmf99OkQXUH6KJZMSBTAzukXvIM4VUd3zzp-pfeawIw",
  privateKey: "sVCFMnoVH9TE9BHVuQIKiUEk83FOzJ-ZLsibPWQ-BuA",
};

function b64urlDecodeJson(seg: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(seg)));
}

describe("base64url", () => {
  it("round-trips arbitrary bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 65, 66]);
    expect(bytesToB64url(bytes)).not.toContain("=");
    expect(Array.from(b64urlToBytes(bytesToB64url(bytes)))).toEqual(Array.from(bytes));
  });
});

describe("buildVapidJwt", () => {
  it("produces a 3-segment ES256 JWT with the endpoint origin as aud", async () => {
    const jwt = await buildVapidJwt("https://fcm.googleapis.com", VAPID);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);

    const header = b64urlDecodeJson(parts[0]!);
    expect(header).toMatchObject({ typ: "JWT", alg: "ES256" });

    const claims = b64urlDecodeJson(parts[1]!);
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toBe(VAPID.subject);
    expect(typeof claims.exp).toBe("number");
    // exp within ~12h of now (allow generous slack for slow CI).
    const skew = (claims.exp as number) - Math.floor(Date.now() / 1000);
    expect(skew).toBeGreaterThan(11 * 3600);
    expect(skew).toBeLessThanOrEqual(12 * 3600 + 5);

    // Raw ES256 signature is 64 bytes (r||s).
    expect(b64urlToBytes(parts[2]!).length).toBe(64);
  });
});

describe("encryptPayload (RFC 8291 aes128gcm)", () => {
  it("emits a well-formed body: 21-byte fixed header + 65-byte key id + GCM record", async () => {
    // Stand in for a browser subscription: a fresh ECDH P-256 public point +
    // a 16-byte auth secret.
    const ua = (await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    )) as CryptoKeyPair;
    const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
    const auth = crypto.getRandomValues(new Uint8Array(16));

    const plaintext = Uint8Array.from(new TextEncoder().encode(JSON.stringify({ title: "Hi", body: "there" })));
    const body = await encryptPayload(plaintext, uaPublic, auth);

    // Header: salt(16) || rs(4) || idlen(1) || keyid(65) = 86 bytes, then the
    // ciphertext = (plaintext + 1 delimiter byte) + 16-byte GCM tag.
    const HEADER = 16 + 4 + 1 + 65;
    expect(body.length).toBe(HEADER + (plaintext.length + 1) + 16);

    // record size field is 4096, big-endian, at offset 16.
    const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
    expect(rs).toBe(4096);

    // idlen byte announces a 65-byte uncompressed P-256 key id.
    expect(body[20]).toBe(65);
    // and the key id is itself a valid uncompressed point (leading 0x04).
    expect(body[21]).toBe(0x04);
  });
});

/**
 * Signs a real ES256 JWT with a freshly generated P-256 key and verifies the
 * signature with WebCrypto — proves the PEM parsing, raw r||s signature
 * format, and claim shape are what Apple expects, without any network.
 */

import { appleApiJwt, __resetAppleJwtCacheForTests } from "@/lib/billing/apple/jwt";

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function generatePemKeyPair(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let bin = "";
  for (const b of pkcs8) bin += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
  return { pem, publicKey: pair.publicKey };
}

describe("appleApiJwt", () => {
  beforeEach(() => __resetAppleJwtCacheForTests());

  it("produces a verifiable ES256 JWT with the App Store Connect claim set", async () => {
    const { pem, publicKey } = await generatePemKeyPair();
    const token = await appleApiJwt({
      issuerId: "issuer-uuid",
      keyId: "KEY123",
      privateKeyPem: pem,
      bundleId: "com.makeitcompound.app",
    });

    const [h, p, s] = token.split(".") as [string, string, string];
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h)));
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(p)));

    expect(header).toEqual({ alg: "ES256", kid: "KEY123", typ: "JWT" });
    expect(payload.iss).toBe("issuer-uuid");
    expect(payload.aud).toBe("appstoreconnect-v1");
    expect(payload.bid).toBe("com.makeitcompound.app");
    expect(payload.exp - payload.iat).toBe(300);

    const sig = b64urlToBytes(s);
    expect(sig.length).toBe(64); // raw r||s, never DER
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sig.buffer as ArrayBuffer,
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);
  });

  it("accepts \\n-escaped PEM values (wrangler secret put pastes)", async () => {
    const { pem } = await generatePemKeyPair();
    const escaped = pem.replace(/\n/g, "\\n");
    const token = await appleApiJwt({
      issuerId: "i",
      keyId: "k",
      privateKeyPem: escaped,
      bundleId: "b",
    });
    expect(token.split(".")).toHaveLength(3);
  });

  it("reuses a cached token for the same config within its lifetime", async () => {
    const { pem } = await generatePemKeyPair();
    const cfg = { issuerId: "i", keyId: "k", privateKeyPem: pem, bundleId: "b" };
    const first = await appleApiJwt(cfg);
    const second = await appleApiJwt(cfg);
    expect(second).toBe(first);
  });
});

/**
 * App Store Server API authentication — ES256 JWT, WebCrypto only.
 *
 * Deliberately NOT Apple's official server library: its x509 chain
 * validation leans on Node crypto that is unreliable in workerd. We never
 * verify Apple's JWS locally anyway (see server-api.ts trust model), so all
 * we need is to SIGN our own API JWTs: ES256 over the App Store Connect
 * in-app-purchase key (.p8, PKCS#8 PEM).
 *
 * JWS ES256 signatures are raw r||s (64 bytes) — exactly what
 * crypto.subtle.sign(ECDSA/P-256/SHA-256) emits, no DER conversion needed.
 */

export interface AppleJwtConfig {
  issuerId:      string;
  keyId:         string;
  /** PKCS#8 PEM (-----BEGIN PRIVATE KEY-----). Raw or with literal \n. */
  privateKeyPem: string;
  bundleId:      string;
}

const TOKEN_TTL_SEC = 300; // Apple caps App Store Server API tokens at 60 min; short-lived is safer.
const REUSE_MARGIN_SEC = 60;

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeJson(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

function pemToPkcs8Bytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

interface CachedToken {
  cacheKey:    string;
  token:       string;
  expEpochSec: number;
}

let cached: CachedToken | null = null;
let cachedKey: { cacheKey: string; key: CryptoKey } | null = null;

/** Test hook — clears the module-level token/key caches. */
export function __resetAppleJwtCacheForTests(): void {
  cached = null;
  cachedKey = null;
}

async function importSigningKey(cfg: AppleJwtConfig, cacheKey: string): Promise<CryptoKey> {
  if (cachedKey?.cacheKey === cacheKey) return cachedKey.key;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8Bytes(cfg.privateKeyPem).buffer as ArrayBuffer,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  cachedKey = { cacheKey, key };
  return key;
}

/**
 * Mint (or reuse) a signed App Store Server API bearer token. Cached at
 * module level until shortly before expiry — cheap across a worker isolate's
 * lifetime, and a cold isolate just re-signs.
 */
export async function appleApiJwt(cfg: AppleJwtConfig): Promise<string> {
  const cacheKey = `${cfg.issuerId}:${cfg.keyId}:${cfg.bundleId}`;
  const nowSec = Math.floor(Date.now() / 1000);
  if (cached && cached.cacheKey === cacheKey && cached.expEpochSec - REUSE_MARGIN_SEC > nowSec) {
    return cached.token;
  }

  const header  = { alg: "ES256", kid: cfg.keyId, typ: "JWT" };
  const payload = {
    iss: cfg.issuerId,
    iat: nowSec,
    exp: nowSec + TOKEN_TTL_SEC,
    aud: "appstoreconnect-v1",
    bid: cfg.bundleId,
  };

  const signingInput = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(payload)}`;
  const key = await importSigningKey(cfg, cacheKey);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(signingInput),
  );

  const token = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
  cached = { cacheKey, token, expEpochSec: payload.exp };
  return token;
}

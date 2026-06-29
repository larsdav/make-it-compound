/**
 * Web Push — VAPID + RFC 8291 payload encryption on WebCrypto only.
 *
 * The npm `web-push` package depends on Node's `crypto` (DH, HKDF, GCM via
 * Node streams) and does NOT run on the Cloudflare Workers runtime. This is a
 * dependency-free reimplementation against `crypto.subtle`, so it runs in the
 * consumer worker where the DO + secrets already live.
 *
 * Two RFCs:
 *   • RFC 8292 (VAPID) — an ES256 JWT in the `Authorization: vapid t=…, k=…`
 *     header identifies *us* to the push service (Apple/Google/Mozilla).
 *   • RFC 8291 (Message Encryption, `aes128gcm`) — the payload is encrypted to
 *     the subscription's ECDH public key + auth secret so only the subscriber's
 *     browser can read it. The push service relays opaque ciphertext.
 *
 * Pure + side-effect-free except `sendWebPush`, which does the network POST.
 * No env access — the caller injects the VAPID material so this stays unit-
 * testable and reusable from any worker.
 *
 * Send result is classified: `gone` (404/410) means the subscription is dead
 * and the caller MUST delete it; `failed` is transient; `ok` is delivered.
 */

export interface VapidKeys {
  /** `mailto:` or `https:` contact, per RFC 8292 §2.1. */
  subject:    string;
  /** Uncompressed P-256 public point, base64url (the value sites pass to the browser). */
  publicKey:  string;
  /** Raw 32-byte private scalar `d`, base64url. */
  privateKey: string;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  /** Client ECDH public key (`keys.p256dh`), base64url. */
  p256dh:   string;
  /** Client auth secret (`keys.auth`), base64url. */
  auth:     string;
}

export interface SendOptions {
  /** Seconds the push service should retain the message if the device is offline. */
  ttlSeconds?: number;
  urgency?:    "very-low" | "low" | "normal" | "high";
  /** Collapse key — a newer message with the same topic replaces an undelivered older one. */
  topic?:      string;
}

export type SendResult =
  | { status: "ok" }
  | { status: "gone" }            // 404/410 — delete the subscription
  | { status: "failed"; code: number; detail?: string };

// ── base64url ────────────────────────────────────────────────────────────────
//
// All byte helpers are pinned to ArrayBuffer-backed Uint8Arrays (`Bytes`) so
// they satisfy WebCrypto's BufferSource, which (since TS 5.7) excludes the
// SharedArrayBuffer-backed `Uint8Array<ArrayBufferLike>` the default
// constructors infer.

type Bytes = Uint8Array<ArrayBuffer>;

export function b64urlToBytes(s: string): Bytes {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const utf8 = (s: string): Bytes => Uint8Array.from(new TextEncoder().encode(s));

function concat(...parts: Uint8Array[]): Bytes {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// ── VAPID JWT (RFC 8292, ES256) ──────────────────────────────────────────────

// Importing the signing key derives x/y from the public point; memoize per
// public+private pair so a fan-out batch imports once, not per message.
let signKeyCache: { id: string; key: CryptoKey } | null = null;

async function importVapidSigningKey(keys: VapidKeys): Promise<CryptoKey> {
  const id = keys.publicKey + "." + keys.privateKey;
  if (signKeyCache?.id === id) return signKeyCache.key;

  const point = b64urlToBytes(keys.publicKey); // 0x04 || x(32) || y(32)
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("VAPID public key must be a 65-byte uncompressed P-256 point");
  }
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x:   bytesToB64url(point.subarray(1, 33)),
    y:   bytesToB64url(point.subarray(33, 65)),
    d:   keys.privateKey,
    ext: true,
  };
  const key = await crypto.subtle.importKey(
    "jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  signKeyCache = { id, key };
  return key;
}

/** Build the ES256 VAPID JWT for one push endpoint's origin (the `aud`). */
export async function buildVapidJwt(audience: string, keys: VapidKeys): Promise<string> {
  const header = bytesToB64url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bytesToB64url(utf8(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, // 12h, RFC 8292 max 24h
    sub: keys.subject,
  })));
  const signingInput = `${header}.${claims}`;
  const signingKey = await importVapidSigningKey(keys);
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, signingKey, utf8(signingInput),
  );
  // WebCrypto ECDSA already emits raw r||s (64 bytes) — exactly JWS ES256.
  return `${signingInput}.${bytesToB64url(new Uint8Array(sig))}`;
}

// ── Payload encryption (RFC 8291 / RFC 8188 aes128gcm) ───────────────────────

async function hkdf(
  salt: Bytes, ikm: Bytes, info: Bytes, length: number,
): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8,
  );
  return new Uint8Array(bits);
}

/**
 * Encrypt `plaintext` to a subscription per RFC 8291. Returns the full
 * `aes128gcm` body (header carrying salt + our ephemeral public key, then the
 * single GCM record). Record size is fixed at 4096 — our payloads are a few
 * hundred bytes, well under any push service's 4 KB cap.
 */
export async function encryptPayload(
  plaintext: Bytes, p256dh: Bytes, auth: Bytes,
): Promise<Bytes> {
  // Ephemeral application-server ECDH keypair (one per message).
  const asKeyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
  ) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey)); // 65

  const uaPublicKey = await crypto.subtle.importKey(
    "raw", p256dh, { name: "ECDH", namedCurve: "P-256" }, false, [],
  );
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaPublicKey }, asKeyPair.privateKey, 256,
  ));

  const salt = crypto.getRandomValues(new Uint8Array(16));

  // IKM = HKDF(salt=auth_secret, ikm=ecdh, info="WebPush: info"\0 ua_pub as_pub)
  const keyInfo = concat(utf8("WebPush: info\0"), p256dh, asPublic);
  const ikm = await hkdf(auth, ecdhSecret, keyInfo, 32);

  // CEK + NONCE from IKM keyed on the record salt.
  const cek   = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);

  // Single record: plaintext || 0x02 (the last-record delimiter).
  const record = concat(plaintext, new Uint8Array([0x02]));
  const cekKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 }, cekKey, record,
  ));

  // Header: salt(16) || rs(4, BE) || idlen(1)=65 || keyid(as_public, 65).
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = 65;
  header.set(asPublic, 21);

  return concat(header, ciphertext);
}

// ── SSRF guard ───────────────────────────────────────────────────────────────
// The push `endpoint` is supplied by the browser at subscribe time and the
// worker later POSTs to it. Without a host allowlist an authenticated user
// could register an arbitrary URL and turn the worker into an SSRF relay.
// These are the only hosts the W3C Push services live on.
const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".googleapis.com",             // FCM (fcm.googleapis.com / android.googleapis.com)
  ".push.services.mozilla.com",  // Firefox
  ".push.apple.com",             // Safari / Apple
  ".notify.windows.com",         // Edge / Windows (WNS)
];

/** True only when `endpoint` is an HTTPS URL on a known Web Push service. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOST_SUFFIXES.some((s) => host === s.slice(1) || host.endsWith(s));
}

// ── Send ─────────────────────────────────────────────────────────────────────

/** Encrypt + POST a JSON payload to one subscription. Never throws — network
 *  and HTTP failures are returned as a classified `SendResult`. */
export async function sendWebPush(
  sub: PushSubscriptionKeys,
  payload: unknown,
  keys: VapidKeys,
  opts: SendOptions = {},
): Promise<SendResult> {
  // SSRF guard — never fetch an endpoint that isn't a known push service. Treat
  // a disallowed host like a dead subscription so the caller prunes it.
  if (!isAllowedPushEndpoint(sub.endpoint)) {
    return { status: "gone" };
  }
  try {
    const body = await encryptPayload(
      utf8(JSON.stringify(payload)),
      b64urlToBytes(sub.p256dh),
      b64urlToBytes(sub.auth),
    );
    const aud = new URL(sub.endpoint).origin;
    const jwt = await buildVapidJwt(aud, keys);

    const headers: Record<string, string> = {
      "Content-Encoding": "aes128gcm",
      "Content-Type":     "application/octet-stream",
      "TTL":              String(opts.ttlSeconds ?? 24 * 60 * 60),
      "Urgency":          opts.urgency ?? "normal",
      "Authorization":    `vapid t=${jwt}, k=${keys.publicKey}`,
    };
    if (opts.topic) headers["Topic"] = opts.topic;

    const res = await fetch(sub.endpoint, { method: "POST", headers, body });
    if (res.ok) return { status: "ok" };
    if (res.status === 404 || res.status === 410) return { status: "gone" };
    return { status: "failed", code: res.status, detail: await res.text().catch(() => undefined) };
  } catch (err) {
    return { status: "failed", code: 0, detail: err instanceof Error ? err.message : String(err) };
  }
}

/** Read VAPID material from a worker env. Returns null when unconfigured so
 *  the push path degrades to a no-op (the in-app bell still works). */
export function vapidFromEnv(env: {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  ADMIN_ALERT_EMAIL?: string;
}): VapidKeys | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return null;
  return {
    publicKey:  env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject:    env.VAPID_SUBJECT
      ?? (env.ADMIN_ALERT_EMAIL ? `mailto:${env.ADMIN_ALERT_EMAIL}` : "mailto:hello@makeitcompound.com"),
  };
}

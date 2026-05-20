/**
 * HMAC-signed unsubscribe tokens. One-click unsubscribe must work without
 * an auth round-trip (CAN-SPAM + List-Unsubscribe), so we sign
 * `${userId}:${type}` with DATA_ENCRYPTION_KEY and embed the base64url
 * digest as a query param.
 *
 * Token format: `<userId>.<base64url(hmac)>`
 */

const enc = new TextEncoder();

export type UnsubKind = "nudge" | "wins" | "monthly_report" | "all";

async function hmac(message: string, key: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return new Uint8Array(sig);
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/") + "==".slice((s.length + 2) % 4);
  const bin = atob(norm);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export async function signUnsubToken(userId: string, type: UnsubKind): Promise<string> {
  const key = process.env.DATA_ENCRYPTION_KEY;
  if (!key) throw new Error("DATA_ENCRYPTION_KEY not configured");
  const sig = await hmac(`${userId}:${type}`, key);
  return `${userId}.${toBase64Url(sig)}`;
}

export async function verifyUnsubToken(
  token: string,
  type:  UnsubKind,
): Promise<string | null> {
  const key = process.env.DATA_ENCRYPTION_KEY;
  if (!key) return null;

  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const userId = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);

  let providedSig: Uint8Array;
  try { providedSig = fromBase64Url(sigB64); } catch { return null; }

  const expected = await hmac(`${userId}:${type}`, key);
  return timingSafeEqual(providedSig, expected) ? userId : null;
}

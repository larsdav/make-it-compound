import { createClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";
import { authDebug } from "./auth-diagnostics";

// Tokens live in the device keychain/keystore — never AsyncStorage.
//
// IMPORTANT: expo-secure-store has a ~2048-byte soft limit per value — on
// Android an oversized write "may not be stored correctly", so a Supabase
// session (two ES256 JWTs + the full user object incl. MFA `factors`) that
// runs over it was silently dropped → the user landed on the email/magic-link
// screen on cold start (the biometric lock has no session to unlock).
//
// Two reliability goals, both driven by the refresh-token reuse-revocation bug
// (2026-06-23 — with rotation + reuse detection ON, a token refresh that the OS
// kills mid-write leaves the OLD token on disk; the next launch re-presents it
// and the server revokes the whole session family → logout):
//
//   1. FEWER WRITES. A typical 1-factor session is ~1.9 KB — already under the
//      limit — so it goes in a SINGLE keychain write, not the ~7 sequential ops
//      the old char-based chunker used. Fewer ops = a far smaller window for
//      Android to freeze/kill the process mid-persist and lose the new token.
//      (The old adapter split at 1800 *characters* and measured chars, so it
//      needlessly chunked sub-2 KB sessions.)
//   2. COMMIT-LAST, NON-DESTRUCTIVE. The head key is written LAST and is the
//      atomic commit. Oversized values write their chunks to a FRESH
//      generation (`<key>.<gen>.<i>`, gen toggling 0↔1) before the head flips,
//      so an interrupted write can only leave the PREVIOUS fully-valid value on
//      disk — never a corrupt/partial blob (which the old delete-first path
//      produced, a guaranteed logout). No client storage scheme can guarantee
//      the *new* token survives an OS kill, but this minimises the odds and
//      removes partial-write corruption entirely.
//
// Head formats: a plain value (no `chunked:` prefix) is returned verbatim — so
// small writes and other Supabase keys (PKCE verifier, etc.) are unchanged.
// `chunked:<gen>:<count>` is the current multi-chunk form; `chunked:<count>`
// (no gen) is the legacy form, still READ for already-persisted sessions.
const SINGLE_WRITE_MAX = 2000; // bytes — headroom under the ~2048 soft limit
const CHUNK_BYTES = 1800; // bytes per chunk for the oversized fallback
const HEAD_PREFIX = "chunked:";
const MAX_CHUNKS = 8; // bound for the sign-out wipe; a session never exceeds ~3

/** UTF-8 byte length (RN/Hermes has no Buffer); sessions are ASCII-dominant but
 *  a user's name can be multibyte, so size by bytes, not chars. */
function utf8Bytes(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4; // surrogate pair → one 4-byte code point
      i++;
    } else bytes += 3;
  }
  return bytes;
}

interface HeadInfo {
  legacy: boolean;
  gen: number;
  count: number;
}

function parseHead(head: string): HeadInfo | null {
  if (!head.startsWith(HEAD_PREFIX)) return null;
  const parts = head.slice(HEAD_PREFIX.length).split(":");
  if (parts.length === 1) {
    const count = Number.parseInt(parts[0] ?? "", 10);
    return Number.isFinite(count) && count > 0 ? { legacy: true, gen: 0, count } : null;
  }
  if (parts.length === 2) {
    const gen = Number.parseInt(parts[0] ?? "", 10);
    const count = Number.parseInt(parts[1] ?? "", 10);
    return Number.isFinite(gen) && Number.isFinite(count) && count > 0
      ? { legacy: false, gen, count }
      : null;
  }
  return null;
}

const chunkKey = (key: string, info: { legacy: boolean; gen: number }, i: number): string =>
  info.legacy ? `${key}.${i}` : `${key}.${info.gen}.${i}`;

/** Split into chunks each ≤ maxBytes of UTF-8, never splitting a code point. */
function splitByBytes(value: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let cur = "";
  let curBytes = 0;
  for (const ch of value) {
    const b = utf8Bytes(ch);
    if (curBytes + b > maxBytes && cur.length > 0) {
      chunks.push(cur);
      cur = "";
      curBytes = 0;
    }
    cur += ch;
    curBytes += b;
  }
  if (cur.length > 0 || chunks.length === 0) chunks.push(cur);
  return chunks;
}

async function deleteChunks(key: string, info: HeadInfo): Promise<void> {
  for (let i = 0; i < info.count; i++) await SecureStore.deleteItemAsync(chunkKey(key, info, i));
}

async function setItemChunked(key: string, value: string): Promise<void> {
  const prevHead = await SecureStore.getItemAsync(key);
  const prev = prevHead !== null ? parseHead(prevHead) : null;

  if (utf8Bytes(value) <= SINGLE_WRITE_MAX) {
    // One atomic write — this IS the commit. Session JSON starts with "{", a
    // PKCE verifier with base64/hex, so a stored value never collides with the
    // `chunked:` head prefix and reads back verbatim.
    await SecureStore.setItemAsync(key, value);
    if (prev) await deleteChunks(key, prev); // drop any old chunk tails
    return;
  }

  // Oversized: write the new generation's chunks to FRESH keys, then flip the
  // head (commit). Until the head write lands, the old head still points at the
  // intact old generation, so a mid-write kill never corrupts the readable
  // value.
  const newGen = prev && !prev.legacy && prev.gen === 0 ? 1 : 0;
  const parts = splitByBytes(value, CHUNK_BYTES);
  for (const [i, part] of parts.entries()) {
    await SecureStore.setItemAsync(chunkKey(key, { legacy: false, gen: newGen }, i), part);
  }
  await SecureStore.setItemAsync(key, `${HEAD_PREFIX}${newGen}:${parts.length}`); // COMMIT
  if (prev) await deleteChunks(key, prev); // best-effort cleanup of the old gen
}

async function getItemChunked(key: string): Promise<string | null> {
  const head = await SecureStore.getItemAsync(key);
  if (head === null) return null;
  const info = parseHead(head);
  if (!info) return head; // plain value (small write / other Supabase keys)
  let out = "";
  for (let i = 0; i < info.count; i++) {
    const part = await SecureStore.getItemAsync(chunkKey(key, info, i));
    if (part === null) return null; // a missing chunk = incomplete/corrupt → absent
    out += part;
  }
  return out;
}

async function removeItemChunked(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key);
  // Wipe chunks for BOTH generations + the legacy layout (bounded), so no stale
  // token fragment — incl. orphans from an interrupted write — survives a
  // sign-out. deleteItemAsync on an absent key is a no-op.
  for (let i = 0; i < MAX_CHUNKS; i++) {
    await SecureStore.deleteItemAsync(`${key}.${i}`); // legacy
    await SecureStore.deleteItemAsync(`${key}.0.${i}`);
    await SecureStore.deleteItemAsync(`${key}.1.${i}`);
  }
}

// Exported for the chunking regression test; the Supabase client below is the
// only production consumer.
export const ExpoSecureStoreAdapter = {
  getItem: (key: string) => getItemChunked(key),
  setItem: (key: string, value: string) => setItemChunked(key, value),
  removeItem: (key: string) => removeItemChunked(key),
};

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!url || !anonKey) {
  throw new Error(
    "Missing EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY — copy mobile/.env.example to mobile/.env and fill it in.",
  );
}

// Narrowed copies — the throw above guarantees these, but TS control-flow
// narrowing doesn't reach into function bodies (verifyCurrentPassword).
const supabaseUrl: string = url;
const supabaseAnonKey: string = anonKey;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: Platform.OS === "web" ? undefined : ExpoSecureStoreAdapter,
    autoRefreshToken: true,
    persistSession: true,
    // The (auth)/verify deep-link handler calls verifyOtp itself.
    detectSessionInUrl: false,
    // Diagnostic only: capture WHY a persisted session is dropped on cold start
    // (the "back to email after time away" report). authDebug matches only the
    // decisive drop lines and never serializes a token-bearing arg — see
    // lib/auth-diagnostics.ts. No behavioral change to the auth flow.
    debug: authDebug,
  },
});

// Supabase's RN guidance: only run the auto-refresh timer while the app is in
// the foreground. Without this the background timer keeps firing refreshes the
// OS may suspend mid-flight; tying it to AppState keeps the access token fresh
// whenever the user is actually looking at the app.
if (Platform.OS !== "web") {
  AppState.addEventListener("change", (state) => {
    if (state === "active") {
      void supabase.auth.startAutoRefresh();
    } else {
      void supabase.auth.stopAutoRefresh();
    }
  });
}

/**
 * Verify the user's CURRENT password without touching the live session —
 * a throwaway non-persisting client signs in and is discarded. Used by the
 * change-password flow on Settings → Security (mirrors the web
 * setPasswordAction's server-side check). Returns true when the password
 * is correct.
 */
export async function verifyCurrentPassword(email: string, password: string): Promise<boolean> {
  const bare = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error } = await bare.auth.signInWithPassword({ email, password });
  return !error;
}

/**
 * Current access token for `Authorization: Bearer` API calls, or null when
 * signed out. Goes through supabase-js so an expired token is refreshed
 * instead of sent stale (both Supabase projects sign with asymmetric ES256;
 * the server verifies via JWKS in lib/auth/jwt-fast.ts).
 */
export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

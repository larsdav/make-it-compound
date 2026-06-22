import { createClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";

// Tokens live in the device keychain/keystore — never AsyncStorage.
//
// IMPORTANT: expo-secure-store has a HARD ~2048-byte limit per value (it
// doesn't just warn — on Android the oversized write FAILS). A Supabase
// session (two ES256 JWTs + the full user object incl. MFA `factors`)
// routinely runs 2.5–3 KB, so storing it under a single key silently dropped
// the persisted session on Android → the user landed on the email/magic-link
// screen on every cold start (the biometric lock had no session to unlock).
//
// This adapter chunks values larger than the limit across `<key>.0`, `<key>.1`
// … and records the count in the head key as `chunked:<n>`. A plain
// (non-chunked) head value is read back verbatim, so legacy/small writes and
// other Supabase storage keys keep working unchanged.
const CHUNK_SIZE = 1800; // conservative vs the 2048-byte limit (UTF-8 headroom)
const isChunkHead = (v: string) => v.startsWith("chunked:");

async function setItemChunked(key: string, value: string): Promise<void> {
  // Clear any previous chunks first so a shorter value can't leave stale tails
  // that would corrupt a later read.
  await removeItemChunked(key);
  if (value.length <= CHUNK_SIZE) {
    await SecureStore.setItemAsync(key, value);
    return;
  }
  const count = Math.ceil(value.length / CHUNK_SIZE);
  for (let i = 0; i < count; i++) {
    await SecureStore.setItemAsync(`${key}.${i}`, value.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
  }
  await SecureStore.setItemAsync(key, `chunked:${count}`);
}

async function getItemChunked(key: string): Promise<string | null> {
  const head = await SecureStore.getItemAsync(key);
  if (head === null) return null;
  if (!isChunkHead(head)) return head; // plain value (legacy / small / other keys)
  const count = Number.parseInt(head.slice("chunked:".length), 10);
  if (!Number.isFinite(count) || count <= 0) return null;
  let out = "";
  for (let i = 0; i < count; i++) {
    const part = await SecureStore.getItemAsync(`${key}.${i}`);
    if (part === null) return null; // a missing chunk = corrupt → treat as absent
    out += part;
  }
  return out;
}

async function removeItemChunked(key: string): Promise<void> {
  const head = await SecureStore.getItemAsync(key);
  await SecureStore.deleteItemAsync(key);
  if (head !== null && isChunkHead(head)) {
    const count = Number.parseInt(head.slice("chunked:".length), 10);
    if (Number.isFinite(count)) {
      for (let i = 0; i < count; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
    }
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

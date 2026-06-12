import { createClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

// Tokens live in the device keychain/keystore — never AsyncStorage.
// SecureStore warns above 2048 bytes but stores larger values fine on both
// platforms; the Supabase session JSON is ~1–3 KB.
const ExpoSecureStoreAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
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

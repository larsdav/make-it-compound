/**
 * Supabase client for the mobile app.
 *
 * The web app gets its identity from cookies; mobile relies on Supabase
 * JS SDK's session-persistence layer over expo-secure-store (Keychain on
 * iOS, EncryptedSharedPreferences on Android) — refresh tokens NEVER
 * touch AsyncStorage. The short-lived access token DOES live in
 * AsyncStorage so the SDK's expiry math works without an unlock prompt
 * for every API call.
 *
 * After a successful sign-in, the access token from
 * `supabase.auth.getSession()` is what every /api/* request sends as
 * `Authorization: Bearer <jwt>`. See src/api/client.ts.
 */

import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { createClient, type SupabaseClientOptions } from "@supabase/supabase-js";
import Constants from "expo-constants";

interface ExpoExtra {
  supabaseUrl:     string;
  supabaseAnonKey: string;
  apiBaseUrl:      string;
  sentryDsn?:      string;
  maestroBearer?:  string;
  isMaestroBuild?: boolean;
}
const extra = (Constants.expoConfig?.extra ?? {}) as ExpoExtra;

if (!extra.supabaseUrl || !extra.supabaseAnonKey) {
  // Surface the misconfiguration at module-eval time — better than a
  // mysterious 401 later. Build-time check in app.config.ts already throws
  // if the env vars are missing; this is the runtime safety net.
  throw new Error(
    "[mobile/supabase] supabaseUrl + supabaseAnonKey must be set in expo-constants extra",
  );
}

/**
 * Storage adapter: refresh tokens to SecureStore (Keychain on iOS,
 * EncryptedSharedPreferences on Android), everything else to AsyncStorage.
 * The Supabase SDK calls a single store for everything, so we route by
 * key prefix.
 *
 * Key sanitization: SecureStore requires keys matching [A-Za-z0-9._-].
 * We hash any key that contains unsafe chars instead of replacing them
 * with `_`, because replacement risks collisions across two distinct
 * Supabase keys that differ only in their non-alphanumeric characters.
 * Hashing is overkill for today's Supabase key shape (`sb-<ref>-auth-token`)
 * but makes the adapter robust to upstream key-format changes.
 */
const REFRESH_KEY_SUFFIX = "auth-token";
const SAFE_KEY_RE        = /^[A-Za-z0-9._-]+$/;

async function secureKey(key: string): Promise<string> {
  if (SAFE_KEY_RE.test(key)) return key;
  // Async djb2 — deterministic, no crypto import needed.
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) | 0;
  return `_h${(h >>> 0).toString(36)}`;
}

// DEV-ONLY escape hatch: route the whole session (incl. refresh token) to
// AsyncStorage so a session can be injected via adb for emulator testing.
// Double-gated so it can NEVER ship enabled: requires a dev build AND an
// explicit opt-in env var. Production builds always keep refresh tokens in
// SecureStore/Keychain. To use on the emulator: set
// EXPO_PUBLIC_DEV_ALL_ASYNCSTORAGE=1 in apps/mobile/.env.local (gitignored).
const DEV_ALL_ASYNCSTORAGE =
  __DEV__ && process.env.EXPO_PUBLIC_DEV_ALL_ASYNCSTORAGE === "1";

const storage = {
  async getItem(key: string): Promise<string | null> {
    if (!DEV_ALL_ASYNCSTORAGE && key.endsWith(REFRESH_KEY_SUFFIX)) {
      try { return await SecureStore.getItemAsync(await secureKey(key)); }
      catch { return null; }
    }
    return AsyncStorage.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    if (!DEV_ALL_ASYNCSTORAGE && key.endsWith(REFRESH_KEY_SUFFIX)) {
      await SecureStore.setItemAsync(await secureKey(key), value);
      return;
    }
    await AsyncStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    if (!DEV_ALL_ASYNCSTORAGE && key.endsWith(REFRESH_KEY_SUFFIX)) {
      await SecureStore.deleteItemAsync(await secureKey(key));
      return;
    }
    await AsyncStorage.removeItem(key);
  },
};

const options: SupabaseClientOptions<"public"> = {
  auth: {
    storage,
    autoRefreshToken:    true,
    persistSession:      true,
    detectSessionInUrl:  false,        // RN handles deep links explicitly
  },
};

export const supabase = createClient(extra.supabaseUrl, extra.supabaseAnonKey, options);

export const apiBaseUrl = extra.apiBaseUrl;

/**
 * Maestro screenshot mode. Belt-and-suspenders gating:
 *
 *   1. `app.config.ts` only forwards `maestroBearer` into `extra` when
 *      `EXPO_PUBLIC_IS_MAESTRO=1` is set at build time. The EAS preview
 *      profile sets it; dev + production never do.
 *   2. The build also stamps `isMaestroBuild: true` so this runtime check
 *      can refuse to honor a leaked bearer that somehow shows up in a
 *      non-Maestro binary.
 *   3. The screenshot demo user JWT must be scoped to a non-prod Supabase
 *      project so a leaked artifact can't reach real customer data.
 */
if (extra.isMaestroBuild && extra.maestroBearer) {
  void supabase.auth.setSession({
    access_token:  extra.maestroBearer,
    refresh_token: "maestro-no-refresh",
  }).catch(() => { /* invalid token — RouteGuard will bounce to sign-in */ });
}

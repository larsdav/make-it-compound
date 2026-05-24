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
}
const extra = (Constants.expoConfig?.extra ?? {}) as ExpoExtra;

if (!extra.supabaseUrl || !extra.supabaseAnonKey) {
  // Surface the misconfiguration at module-eval time — better than a
  // mysterious 401 later.
  throw new Error(
    "[mobile/supabase] supabaseUrl + supabaseAnonKey must be set in app.json `extra`",
  );
}

/**
 * Storage adapter: refresh tokens to SecureStore, everything else to
 * AsyncStorage. The Supabase SDK calls a single store for everything, so
 * we route by key prefix.
 */
const REFRESH_KEY_SUFFIX = "auth-token";

const storage = {
  async getItem(key: string): Promise<string | null> {
    if (key.endsWith(REFRESH_KEY_SUFFIX)) {
      try { return await SecureStore.getItemAsync(key.replace(/[^A-Za-z0-9._-]/g, "_")); }
      catch { return null; }
    }
    return AsyncStorage.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    if (key.endsWith(REFRESH_KEY_SUFFIX)) {
      await SecureStore.setItemAsync(key.replace(/[^A-Za-z0-9._-]/g, "_"), value);
      return;
    }
    await AsyncStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    if (key.endsWith(REFRESH_KEY_SUFFIX)) {
      await SecureStore.deleteItemAsync(key.replace(/[^A-Za-z0-9._-]/g, "_"));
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
 * Maestro screenshot mode: if `extra.maestroBearer` is set (CI plumbs
 * this via app.json injection), pre-seed the session so the auth gate
 * passes immediately. NEVER ship a production build with this set —
 * the screenshot demo user JWT must be scoped to a non-prod Supabase
 * project so a leaked artifact can't reach real data.
 */
if ((extra as { maestroBearer?: string }).maestroBearer) {
  void supabase.auth.setSession({
    access_token:  (extra as { maestroBearer: string }).maestroBearer,
    // We don't have a refresh token under the demo flow; the access
    // token expiry is set wide for the demo user.
    refresh_token: "maestro-no-refresh",
  }).catch(() => { /* invalid token — RouteGuard will bounce to sign-in */ });
}

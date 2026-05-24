/**
 * Biometric / passcode lock helpers. Persisted preference lives in
 * SecureStore — toggling it on requires a successful enrollment check.
 *
 * Lock semantics: a "locked" app is one that has the appLock=on flag
 * AND the most recent active timestamp is older than the threshold.
 * The root layout's useAppLock() effect re-prompts whenever the app
 * comes back to the foreground after the threshold.
 */

import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";

const KEY_ENABLED = "compound_lock_enabled";

export async function isLockEnabled(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(KEY_ENABLED)) === "1";
  } catch { return false; }
}

export async function setLockEnabled(enabled: boolean): Promise<void> {
  try {
    if (enabled) await SecureStore.setItemAsync(KEY_ENABLED, "1");
    else await SecureStore.deleteItemAsync(KEY_ENABLED);
  } catch { /* permissions issue — caller surfaces toast */ }
}

export async function biometricAvailable(): Promise<{ available: boolean; reason?: string }> {
  const hardware = await LocalAuthentication.hasHardwareAsync();
  if (!hardware) return { available: false, reason: "no_hardware" };
  const enrolled = await LocalAuthentication.isEnrolledAsync();
  if (!enrolled) return { available: false, reason: "not_enrolled" };
  return { available: true };
}

export async function authenticate(reason = "Unlock Compound"): Promise<boolean> {
  const { available } = await biometricAvailable();
  if (!available) return false;
  const res = await LocalAuthentication.authenticateAsync({
    promptMessage: reason,
    fallbackLabel: "Enter passcode",
    disableDeviceFallback: false,
  });
  return res.success;
}

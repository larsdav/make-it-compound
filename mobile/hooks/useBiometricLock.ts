import { useCallback, useEffect, useState } from "react";
import * as SecureStore from "expo-secure-store";
import * as Haptics from "expo-haptics";
import { useBiometrics } from "./useBiometrics";

const BIOMETRIC_LOCK_KEY = "biometric_lock_enabled";

/**
 * The biometric-unlock SETTING (stored flag + enrollment prompt). The
 * enforcement layer is components/AppLock.tsx (mounted in the root layout),
 * which reads the same key on cold start + foreground return. This is an
 * app-lock, not an auth factor — a local biometric can't satisfy a Supabase
 * TOTP challenge (Session-1 decision).
 */
export function useBiometricLock() {
  const { isAvailable, label, authenticate } = useBiometrics();
  const [enabled, setEnabledState] = useState(false);

  useEffect(() => {
    void SecureStore.getItemAsync(BIOMETRIC_LOCK_KEY).then((v) => setEnabledState(v === "1"));
  }, []);

  const setEnabled = useCallback(
    async (next: boolean) => {
      if (next) {
        // Confirm enrollment immediately so a broken sensor can't lock the
        // user out later.
        const ok = await authenticate("Confirm to enable app lock");
        if (!ok) return;
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setEnabledState(next);
      await SecureStore.setItemAsync(BIOMETRIC_LOCK_KEY, next ? "1" : "0");
    },
    [authenticate],
  );

  return { isAvailable, label, enabled, setEnabled };
}

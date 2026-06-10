import { useEffect, useState, useCallback } from "react";
import * as LocalAuthentication from "expo-local-authentication";

interface BiometricsState {
  /** Hardware present AND at least one biometric enrolled. */
  isAvailable: boolean;
  /** Face ID / Touch ID / fingerprint — for button copy. */
  label: string;
  authenticate: (promptMessage?: string) => Promise<boolean>;
}

export function useBiometrics(): BiometricsState {
  const [isAvailable, setIsAvailable] = useState(false);
  const [label, setLabel] = useState("Biometrics");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [hasHardware, isEnrolled, types] = await Promise.all([
        LocalAuthentication.hasHardwareAsync(),
        LocalAuthentication.isEnrolledAsync(),
        LocalAuthentication.supportedAuthenticationTypesAsync(),
      ]);
      if (cancelled) return;
      setIsAvailable(hasHardware && isEnrolled);
      if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
        setLabel("Face ID");
      } else if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
        setLabel("Touch ID");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const authenticate = useCallback(async (promptMessage = "Sign in to Compound") => {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: "Cancel",
      disableDeviceFallback: false,
    });
    return result.success;
  }, []);

  return { isAvailable, label, authenticate };
}

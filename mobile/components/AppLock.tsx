import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { useAuthStore } from "../stores/auth";
import { useBiometrics } from "../hooks/useBiometrics";
import { Button } from "./ui/Button";
import { colors } from "../constants/colors";
import { CONTENT_MAX_WIDTH } from "../constants/layout";

/** Same key useBiometricLock writes — the toggle and the enforcement layer
 *  share it. Keep in lockstep with hooks/useBiometricLock.ts. */
const BIOMETRIC_LOCK_KEY = "biometric_lock_enabled";

type LockState =
  | "loading"   // flag not read yet — cover content, don't prompt
  | "locked"    // flag on, not yet authenticated this session
  | "unlocked"; // flag off, or authenticated

/**
 * App-lock enforcement for the Face ID / Touch ID setting. This is a privacy
 * screen for the signed-in session, NOT an auth factor (a local biometric
 * can't satisfy a Supabase TOTP challenge — Session-1 decision).
 *
 * Behavior:
 *   • Cold start with the flag on → opaque cover + biometric prompt before
 *     any product data renders (content stays mounted but hidden, so query
 *     state survives the unlock).
 *   • App backgrounded → re-locks; prompts again on return to foreground.
 *   • No session → never locks (nothing to protect on the welcome screen).
 *   • Fallback: signing out from the lock screen always works, so a broken
 *     sensor can't hold the account hostage (enrollment pre-verifies the
 *     sensor, but hardware can fail later).
 */
export function AppLock({ children }: { children: ReactNode }) {
  const session = useAuthStore((s) => s.session);
  const signOut = useAuthStore((s) => s.signOut);
  const { authenticate, label } = useBiometrics();
  const [lock, setLock] = useState<LockState>("loading");
  const prompting = useRef(false);
  // Mirror `lock` for the AppState listener (registered once) so it reads the
  // current value without re-subscribing.
  const lockRef = useRef<LockState>("loading");
  lockRef.current = lock;

  const prompt = useCallback(async () => {
    // Never prompt unless the app is actually in the foreground — on Android a
    // BiometricPrompt can't attach to a non-resumed Activity, so a prompt
    // fired during the background re-lock is wasted and wedges this guard,
    // leaving the user stuck on the lock screen until a full restart.
    if (prompting.current || AppState.currentState !== "active") return;
    prompting.current = true;
    try {
      const ok = await authenticate("Unlock Compound");
      if (ok) setLock("unlocked");
    } finally {
      prompting.current = false;
    }
  }, [authenticate]);

  // Resolve the stored flag once per mount (cold start).
  useEffect(() => {
    let cancelled = false;
    void SecureStore.getItemAsync(BIOMETRIC_LOCK_KEY).then((v) => {
      if (cancelled) return;
      setLock(v === "1" ? "locked" : "unlocked");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Re-lock when the app leaves the foreground (background only — iOS fires
  // "inactive" for control-center swipes, which shouldn't lock); prompt again
  // on the return-to-foreground ("active") transition. Prompting is tied to
  // becoming active, NOT to the lock-state change, so it can't fire while the
  // app is still backgrounded.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        void SecureStore.getItemAsync(BIOMETRIC_LOCK_KEY).then((v) => {
          if (v === "1") setLock("locked");
        });
      } else if (state === "active" && session !== null && lockRef.current === "locked") {
        void prompt();
      }
    });
    return () => sub.remove();
  }, [session, prompt]);

  const shouldCover = session !== null && lock !== "unlocked";

  // Auto-prompt when the lock screen first becomes visible (cold start /
  // sign-in) — only while foreground (`prompt` self-guards on AppState).
  useEffect(() => {
    if (session !== null && lock === "locked") void prompt();
  }, [session, lock, prompt]);

  return (
    <View style={{ flex: 1 }}>
      {children}
      {shouldCover ? (
        <View
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
          className="items-center justify-center px-8"
        >
          {lock === "locked" ? (
            <>
              <Text className="text-5xl">🔒</Text>
              <Text className="mt-4 font-sans text-xl font-bold text-foreground">
                Compound is locked
              </Text>
              <Text className="mt-2 text-center font-sans text-sm text-muted-foreground">
                Unlock with {label} to see your money.
              </Text>
              {/* Renders outside <Screen> — cap the button column on wide screens. */}
              <View className="mt-6 w-full gap-3" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
                <Button onPress={() => void prompt()}>Unlock with {label}</Button>
                <Button variant="ghost" onPress={() => void signOut()}>
                  Sign out
                </Button>
              </View>
            </>
          ) : null /* "loading" — opaque brand cover only, no flash of data */}
        </View>
      ) : null}
    </View>
  );
}

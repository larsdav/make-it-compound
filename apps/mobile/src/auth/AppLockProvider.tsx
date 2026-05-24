/**
 * App-lock gate. When biometric lock is enabled (Settings → Security),
 * this provider blanks the screen and re-prompts the user every time:
 *
 *   - The app launches (cold start)
 *   - The app foregrounds after `LOCK_AFTER_BACKGROUND_MS` of inactivity
 *
 * Matches Apple HIG's "re-authenticate on resume" pattern (banking apps,
 * password managers). The threshold is intentionally generous (60s) so
 * quick app switches don't feel hostile.
 *
 * Mount this inside the `<RealtimeProvider>` in the root layout — it
 * wraps the route stack so locked screens can never paint.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus, StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/Button";
import { authenticate, isLockEnabled } from "./AppLock";
import { useAuth } from "./AuthContext";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

const LOCK_AFTER_BACKGROUND_MS = 60_000;

type LockState = "unknown" | "unlocked" | "locked";

export function AppLockProvider({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const [lockState, setLockState] = useState<LockState>("unknown");
  const backgroundedAt = useRef<number | null>(null);

  const prompt = useCallback(async (force = false) => {
    const enabled = await isLockEnabled();
    if (!enabled) { setLockState("unlocked"); return; }
    if (!force && lockState === "unlocked") return;
    setLockState("locked");
    const ok = await authenticate("Unlock Compound");
    setLockState(ok ? "unlocked" : "locked");
  }, [lockState]);

  // Signed-out users aren't locked — the sign-in screen has its own gate.
  // Derived in render (not via setState in an effect) so we don't double-render
  // every time `status` flips.
  const effectiveLockState: LockState = status !== "signed-in" ? "unlocked" : lockState;

  // Initial gate on mount + whenever auth flips to signed-in. `prompt`
  // intentionally mutates lockState via an awaited biometric prompt — every
  // setState inside `prompt` happens after an await, so the React Compiler's
  // "setState synchronously in effect" rule is a false positive here.
  useEffect(() => {
    if (status !== "signed-in") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void prompt(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // Background → foreground re-prompt.
  useEffect(() => {
    function onChange(next: AppStateStatus) {
      if (next === "background" || next === "inactive") {
        backgroundedAt.current = Date.now();
        return;
      }
      if (next === "active" && backgroundedAt.current != null) {
        const away = Date.now() - backgroundedAt.current;
        backgroundedAt.current = null;
        if (away >= LOCK_AFTER_BACKGROUND_MS) {
          void prompt(true);
        }
      }
    }
    const sub = AppState.addEventListener("change", onChange);
    return () => sub.remove();
  }, [prompt]);

  // While we don't know yet OR are locked, hide the underlying UI.
  if (status === "signed-in" && effectiveLockState !== "unlocked") {
    return (
      <View style={styles.lockScreen} testID="app-lock-screen">
        <Text style={[typography.display, styles.title]}>Compound is locked</Text>
        <Text style={[typography.body, styles.body]}>
          Verify to continue. Compound locks itself when you switch away to keep your finances private.
        </Text>
        <View style={{ marginTop: 20, minWidth: 240 }}>
          <Button label="Unlock" onPress={() => prompt(true)} testID="app-lock-unlock" />
        </View>
      </View>
    );
  }

  return <>{children}</>;
}

const styles = StyleSheet.create({
  lockScreen: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: colors.brand.green,
    justifyContent: "center", alignItems: "center", padding: 24,
    zIndex: 999,
  },
  title: { color: colors.text.inverse, textAlign: "center" },
  body:  { color: colors.text.inverse, opacity: 0.85, textAlign: "center", marginTop: 12, maxWidth: 320, lineHeight: 22 },
});

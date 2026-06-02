/**
 * Security & lock — biometric (Face ID / Touch ID / fingerprint) gate.
 * Toggling on requires a successful enrollment check.
 */

import { useEffect, useState } from "react";
import { Linking, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { Stack } from "expo-router";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { authenticate, biometricAvailable, isLockEnabled, setLockEnabled } from "@/auth/AppLock";
import { successHaptic } from "@/util/haptics";

export default function SecurityScreen() {
  const [enabled,   setEnabled]   = useState(false);
  const [available, setAvailable] = useState(true);
  const [reason,    setReason]    = useState<string | undefined>();

  useEffect(() => {
    void (async () => {
      const [{ available: ok, reason }, on] = await Promise.all([
        biometricAvailable(),
        isLockEnabled(),
      ]);
      setAvailable(ok);
      setReason(reason);
      setEnabled(on);
    })();
  }, []);

  async function toggle(next: boolean) {
    if (next) {
      const ok = await authenticate("Confirm to enable app lock");
      if (!ok) {
        toast.error("Couldn't verify — lock not changed");
        return;
      }
    }
    await setLockEnabled(next);
    setEnabled(next);
    successHaptic();
    toast.success(next ? "Lock enabled" : "Lock disabled");
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Security & lock" }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]}>App lock</Text>
              <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 2 }]}>
                Require Face ID / Touch ID / passcode every time you open Compound.
              </Text>
            </View>
            <Switch
              testID="security-lock-toggle"
              value={enabled}
              onValueChange={toggle}
              disabled={!available}
              trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
            />
          </View>
        </Card>

        {!available ? (
          <Card style={styles.warn}>
            <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]}>
              {reason === "no_hardware" ? "This device has no biometric sensor." : "No biometrics enrolled."}
            </Text>
            <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 4 }]}>
              You can still set a passcode in the device Settings — the app will use it as a fallback once enrolled.
            </Text>
            <View style={{ marginTop: 12 }}>
              <Button label="Open device settings" variant="secondary" onPress={() => Linking.openSettings()} />
            </View>
          </Card>
        ) : null}

        <Card style={styles.card}>
          <Text style={[typography.bodyEmphasised, { color: colors.text.primary, padding: 16 }]}>
            Sessions
          </Text>
          <Text style={[typography.body, { color: colors.text.secondary, paddingHorizontal: 16, paddingBottom: 16 }]}>
            Compound auto-signs-out after 30 minutes of inactivity. To force sign out everywhere, use
            &ldquo;Sign out&rdquo; from the Settings hub.
          </Text>
        </Card>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  card:    { padding: 0 },
  row:     { padding: 16, flexDirection: "row", alignItems: "center", gap: 12 },
  warn:    { padding: 16, borderColor: colors.brand.gold, borderWidth: 1, backgroundColor: colors.state.warnLight },
});

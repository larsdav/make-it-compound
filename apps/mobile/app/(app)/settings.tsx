/**
 * Settings — minimal v1: identity, app version, sign-out.
 *
 * The full settings surface (notification prefs, household, MFA enrollment,
 * data export) lands once we have the screens to back them. Until then,
 * "Manage on the web" links open the relevant /app/settings pages in the
 * system browser.
 */

import { StyleSheet, Text, View } from "react-native";
import * as Application from "expo-application";
import * as WebBrowser from "expo-web-browser";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { useAuth } from "@/auth/AuthContext";
import { apiBaseUrl } from "@/auth/supabase";

export default function SettingsScreen() {
  const { session, signOut } = useAuth();

  const email      = session?.user?.email ?? "—";
  const appVersion = Application.nativeApplicationVersion ?? "dev";
  const buildId    = Application.nativeBuildVersion ?? "—";

  return (
    <ScreenContainer>
      <View style={styles.content}>
        <Card style={styles.card}>
          <Text style={[typography.caption, styles.label]}>Signed in as</Text>
          <Text style={[typography.body, styles.value]}>{email}</Text>
        </Card>

        <Card style={styles.card}>
          <Pressable
            label="Manage subscription on web"
            onPress={() => WebBrowser.openAuthSessionAsync(
              `${apiBaseUrl}/app/settings/billing`,
              "compound://",
            )}
          />
          <Divider />
          <Pressable
            label="Notification preferences"
            onPress={() => WebBrowser.openAuthSessionAsync(
              `${apiBaseUrl}/app/settings`,
              "compound://",
            )}
          />
          <Divider />
          <Pressable
            label="Privacy policy"
            onPress={() => WebBrowser.openBrowserAsync(`${apiBaseUrl}/privacy`)}
          />
          <Divider />
          <Pressable
            label="Terms of service"
            onPress={() => WebBrowser.openBrowserAsync(`${apiBaseUrl}/terms`)}
          />
        </Card>

        <View style={styles.signOut}>
          <Button label="Sign out" variant="secondary" onPress={() => void signOut()} testID="signout-button" />
        </View>

        <Text style={[typography.caption, styles.versionLine]}>
          v{appVersion} ({buildId})
        </Text>
      </View>
    </ScreenContainer>
  );
}

import { Pressable as RNPressable } from "react-native";

function Pressable({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <RNPressable
      onPress={onPress}
      style={({ pressed }) => [styles.linkRow, pressed && styles.linkPressed]}
      accessibilityRole="button"
    >
      <Text style={[typography.body, styles.linkText]}>{label}</Text>
      <Text style={[typography.body, styles.chevron]}>›</Text>
    </RNPressable>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  content:   { flex: 1, paddingVertical: 16, gap: 16 },
  card:      { padding: 0 },
  label:     { color: colors.text.muted, paddingHorizontal: 16, paddingTop: 16 },
  value:     { color: colors.text.primary, padding: 16, paddingTop: 4 },
  linkRow:   { paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", alignItems: "center" },
  linkPressed: { backgroundColor: colors.surface.divider },
  linkText:  { color: colors.brand.green, flex: 1 },
  chevron:   { color: colors.text.muted, fontSize: 22 },
  divider:   { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  signOut:   { marginTop: 8 },
  versionLine: { color: colors.text.muted, textAlign: "center", marginTop: "auto", paddingBottom: 24 },
});

/**
 * Settings hub. Sub-screens for profile / notifications / security /
 * household / categories. Sign-out lives at the bottom in a destructive
 * style.
 */

import { Alert, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import * as Application from "expo-application";
import * as WebBrowser from "expo-web-browser";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ListRow } from "@/components/ListRow";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { useAuth } from "@/auth/AuthContext";
import { apiBaseUrl } from "@/auth/supabase";

export default function SettingsHubScreen() {
  const router = useRouter();
  const { session, signOut } = useAuth();
  const email = session?.user?.email ?? "—";
  const appVersion = Application.nativeApplicationVersion ?? "dev";
  const buildId    = Application.nativeBuildVersion ?? "—";

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Settings" }} />

      <ScrollView contentContainerStyle={styles.content}>
        <Card variant="tint" style={styles.card}>
          <Text style={styles.cardLabel}>Signed in as</Text>
          <Text style={styles.cardValue} numberOfLines={1}>{email}</Text>
        </Card>

        <Card style={{ padding: 0 }}>
          <ListRow icon="person-outline"        title="Profile"                  onPress={() => router.push("/(app)/settings/profile")}        chevron testID="settings-profile" />
          <ListRow icon="notifications-outline" title="Notification Preferences" onPress={() => router.push("/(app)/settings/notifications")} chevron divider testID="settings-notifications" />
          <ListRow icon="lock-closed-outline"   title="Security & Lock"          onPress={() => router.push("/(app)/settings/security")}       chevron divider testID="settings-security" />
          <ListRow icon="people-outline"        title="Household"                onPress={() => router.push("/(app)/settings/household")}      chevron divider testID="settings-household" />
          <ListRow icon="pricetags-outline"     title="Categories"               onPress={() => router.push("/(app)/settings/categories")}     chevron divider testID="settings-categories" />
        </Card>

        <Card style={{ padding: 0 }}>
          <ListRow
            icon="card-outline"
            title="Manage Subscription"
            subtitle="Open billing in browser"
            onPress={() => WebBrowser.openAuthSessionAsync(`${apiBaseUrl}/app/settings/billing`, "compound://")}
            chevron
          />
          <ListRow
            icon="shield-outline"
            title="Privacy Policy"
            onPress={() => WebBrowser.openBrowserAsync(`${apiBaseUrl}/privacy`)}
            chevron divider
          />
          <ListRow
            icon="document-text-outline"
            title="Terms of Service"
            onPress={() => WebBrowser.openBrowserAsync(`${apiBaseUrl}/terms`)}
            chevron divider
          />
        </Card>

        <View style={{ marginTop: 8 }}>
          <Button
            label="Sign Out"
            variant="secondary"
            testID="signout-button"
            onPress={() => Alert.alert("Sign out?", "You'll need to verify again next time.", [
              { text: "Cancel", style: "cancel" },
              { text: "Sign out", style: "destructive", onPress: () => void signOut() },
            ])}
          />
        </View>

        <Text style={[typography.caption, styles.versionLine]}>v{appVersion} ({buildId})</Text>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:    { paddingVertical: 16, gap: 16 },
  card:       { paddingHorizontal: 18, paddingVertical: 16 },
  cardLabel:  { ...typography.overline, color: colors.text.secondary },
  cardValue:  { ...typography.bodyEmphasised, color: colors.text.primary, marginTop: 4 },
  versionLine:{ ...typography.caption, color: colors.text.muted, textAlign: "center", marginTop: "auto", paddingTop: 24 },
});

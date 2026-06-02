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
        <Card style={styles.card}>
          <Text style={[typography.caption, styles.cardLabel]}>Signed in as</Text>
          <Text style={[typography.body, styles.cardValue]}>{email}</Text>
        </Card>

        <Card style={{ padding: 0 }}>
          <ListRow title="Profile"                onPress={() => router.push("/(app)/settings/profile")}        chevron testID="settings-profile" />
          <ListRow title="Notification preferences" onPress={() => router.push("/(app)/settings/notifications")} chevron divider testID="settings-notifications" />
          <ListRow title="Security & lock"         onPress={() => router.push("/(app)/settings/security")}       chevron divider testID="settings-security" />
          <ListRow title="Household"               onPress={() => router.push("/(app)/settings/household")}      chevron divider testID="settings-household" />
          <ListRow title="Categories"              onPress={() => router.push("/(app)/settings/categories")}     chevron divider testID="settings-categories" />
        </Card>

        <Card style={{ padding: 0 }}>
          <ListRow
            title="Manage subscription"
            subtitle="Open billing in browser"
            onPress={() => WebBrowser.openAuthSessionAsync(`${apiBaseUrl}/app/settings/billing`, "compound://")}
            chevron
          />
          <ListRow
            title="Privacy policy"
            onPress={() => WebBrowser.openBrowserAsync(`${apiBaseUrl}/privacy`)}
            chevron divider
          />
          <ListRow
            title="Terms of service"
            onPress={() => WebBrowser.openBrowserAsync(`${apiBaseUrl}/terms`)}
            chevron divider
          />
        </Card>

        <View style={{ marginTop: 8 }}>
          <Button
            label="Sign out"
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
  card:       { padding: 0 },
  cardLabel:  { color: colors.text.muted, paddingHorizontal: 16, paddingTop: 16 },
  cardValue:  { color: colors.text.primary, padding: 16, paddingTop: 4 },
  versionLine:{ color: colors.text.muted, textAlign: "center", marginTop: "auto", paddingTop: 24 },
});

/**
 * "Connect a bank" landing — explains Plaid + privacy stance, then hands
 * off to the launcher.
 */

import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { PlaidLinkLauncher } from "@/plaid/PlaidLinkLauncher";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

export default function ConnectScreen() {
  const router = useRouter();

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Connect a bank" }} />

      <ScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={[typography.h1, { color: colors.brand.green }]}>Securely link your bank</Text>
          <Text style={[typography.body, styles.intro]}>
            We use Plaid to read transactions and balances. Compound never sees your bank
            password — Plaid does the OAuth handoff and stores the credentials.
          </Text>
        </View>

        <Card style={styles.card}>
          <Bullet text="Read-only. Compound can't move money." />
          <Bullet text="AES-256 encrypted at rest. TLS in transit." />
          <Bullet text="Disconnect anytime in Accounts → details." />
        </Card>

        <PlaidLinkLauncher
          testID="connect-launch-plaid"
          onConnected={() => router.replace("/(app)/accounts")}
        />

        <Button
          label="Add a manual account instead"
          variant="ghost"
          onPress={() => router.push("/(app)/accounts/new")}
          testID="connect-manual"
        />
      </ScrollView>
    </ScreenContainer>
  );
}

function Bullet({ text }: { text: string }) {
  return (
    <View style={styles.bullet}>
      <Text style={styles.bulletDot}>✓</Text>
      <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  intro:   { color: colors.text.secondary, marginTop: 8, lineHeight: 22 },
  card:    { padding: 16, gap: 10 },
  bullet:  { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  bulletDot: { color: colors.state.success, fontSize: 18, fontWeight: "700", width: 20 },
});

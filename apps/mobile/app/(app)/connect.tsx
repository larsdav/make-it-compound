/**
 * "Connect a bank" landing — explains Plaid + privacy stance, then hands
 * off to the launcher.
 */

import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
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
      <Stack.Screen options={{ headerShown: true, title: "Connect a Bank" }} />

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.heroWrap}>
          <View style={styles.heroIcon}>
            <Ionicons name="shield-checkmark" size={28} color={colors.brand.green} />
          </View>
          <Text style={[typography.h1, { color: colors.text.primary, marginTop: 14 }]}>Securely Link Your Bank</Text>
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
          label="Add a Manual Account Instead"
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
      <Ionicons name="checkmark-circle" size={20} color={colors.brand.green} />
      <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  heroWrap:{ alignItems: "center", paddingTop: 12, paddingHorizontal: 8 },
  heroIcon:{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  intro:   { color: colors.text.secondary, marginTop: 8, lineHeight: 22, textAlign: "center" },
  card:    { padding: 16, gap: 12 },
  bullet:  { flexDirection: "row", gap: 12, alignItems: "center" },
});

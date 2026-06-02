/**
 * Forced upgrade screen. Routed to by the (app) layout when the version
 * gate reports `blocked: true`. The only way out is updating the app —
 * we deliberately don't expose a "skip" CTA.
 */

import { useLocalSearchParams } from "expo-router";
import { Linking, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/components/Button";
import { ScreenContainer } from "@/components/ScreenContainer";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

export default function UpdateRequiredScreen() {
  const { storeUrl, minimum } = useLocalSearchParams<{ storeUrl?: string; minimum?: string }>();

  return (
    <ScreenContainer>
      <View style={styles.container}>
        <View style={styles.iconCircle}>
          <Ionicons name="arrow-up-circle-outline" size={32} color={colors.brand.green} />
        </View>
        <Text style={[typography.display, { color: colors.text.primary, textAlign: "center" }]}>Update Compound</Text>
        <Text style={[typography.body, styles.body]}>
          This version is no longer supported. Update to at least{" "}
          <Text style={typography.bodyEmphasised}>v{minimum ?? "the latest version"}</Text> to keep
          using Compound.
        </Text>
        <Button
          label="Open the store"
          icon="open-outline"
          onPress={() => {
            if (storeUrl) void Linking.openURL(storeUrl);
          }}
          testID="update-store-button"
        />
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  container:  { flex: 1, justifyContent: "center", alignItems: "center", padding: 8, gap: 20 },
  iconCircle: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  body:       { color: colors.text.secondary, textAlign: "center" },
});

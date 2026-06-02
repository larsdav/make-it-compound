/**
 * Forced upgrade screen. Routed to by the (app) layout when the version
 * gate reports `blocked: true`. The only way out is updating the app —
 * we deliberately don't expose a "skip" CTA.
 */

import { useLocalSearchParams } from "expo-router";
import { Linking, StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/Button";
import { ScreenContainer } from "@/components/ScreenContainer";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

export default function UpdateRequiredScreen() {
  const { storeUrl, minimum } = useLocalSearchParams<{ storeUrl?: string; minimum?: string }>();

  return (
    <ScreenContainer>
      <View style={styles.container}>
        <Text style={[typography.display, { color: colors.brand.green }]}>Update Compound</Text>
        <Text style={[typography.body, styles.body]}>
          This version is no longer supported. Update to at least{" "}
          <Text style={typography.bodyEmphasised}>v{minimum ?? "the latest version"}</Text> to keep
          using Compound.
        </Text>
        <Button
          label="Open the store"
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
  container: { flex: 1, justifyContent: "center", padding: 8, gap: 20 },
  body:      { color: colors.text.secondary },
});

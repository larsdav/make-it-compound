import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { shadows } from "@/theme/tokens";
import { Button } from "./Button";

interface Props {
  title?:   string;
  message:  string;
  onRetry?: () => void;
}

/** Friendly inline error with optional retry. */
export function ErrorView({ title = "Something went wrong", message, onRetry }: Props) {
  return (
    <View style={[styles.box, shadows.sm]} accessibilityRole="alert">
      <View style={styles.iconCircle}>
        <Ionicons name="alert-circle-outline" size={26} color={colors.state.error} />
      </View>
      <Text style={[typography.h2, { color: colors.text.primary, marginTop: 12 }]}>{title}</Text>
      <Text style={[typography.body, { color: colors.text.secondary, marginTop: 6, textAlign: "center" }]}>{message}</Text>
      {onRetry ? (
        <View style={{ marginTop: 16, alignSelf: "stretch" }}>
          <Button variant="secondary" label="Try again" icon="refresh" onPress={onRetry} testID="error-retry" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    padding:         24,
    backgroundColor: colors.surface.card,
    borderRadius:    16,
    borderWidth:     1,
    borderColor:     colors.surface.border,
    alignItems:      "center",
  },
  iconCircle: {
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.state.errorLight,
    alignItems: "center", justifyContent: "center",
  },
});

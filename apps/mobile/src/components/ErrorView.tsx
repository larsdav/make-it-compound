import { StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { Button } from "./Button";

interface Props {
  title?:   string;
  message:  string;
  onRetry?: () => void;
}

/** Friendly inline error with optional retry. */
export function ErrorView({ title = "Something went wrong", message, onRetry }: Props) {
  return (
    <View style={styles.box} accessibilityRole="alert">
      <Text style={[typography.h2, { color: colors.brand.green }]}>{title}</Text>
      <Text style={[typography.body, { color: colors.text.secondary, marginTop: 8 }]}>{message}</Text>
      {onRetry ? (
        <View style={{ marginTop: 16 }}>
          <Button variant="secondary" label="Try again" onPress={onRetry} testID="error-retry" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    padding:         20,
    backgroundColor: colors.surface.card,
    borderRadius:    16,
    borderWidth:     1,
    borderColor:     colors.surface.border,
  },
});

/**
 * Brand button — primary / secondary / ghost variants.
 *
 * Loading + disabled states are first-class: when `loading` is true, the
 * label is replaced by a spinner and `onPress` no longer fires.
 */

import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

interface Props {
  label:     string;
  onPress?:  () => void;
  variant?:  "primary" | "secondary" | "ghost";
  loading?:  boolean;
  disabled?: boolean;
  testID?:   string;
}

export function Button({ label, onPress, variant = "primary", loading, disabled, testID }: Props) {
  const isPrimary   = variant === "primary";
  const isGhost     = variant === "ghost";
  const isDisabled  = disabled || loading;

  return (
    <Pressable
      testID={testID}
      onPress={isDisabled ? undefined : onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.base,
        isPrimary   && styles.primary,
        !isPrimary && !isGhost && styles.secondary,
        isGhost     && styles.ghost,
        pressed   && !isDisabled && styles.pressed,
        isDisabled && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={isPrimary ? colors.text.inverse : colors.brand.green} />
      ) : (
        <View style={styles.row}>
          <Text style={[
            typography.bodyEmphasised,
            { color: isPrimary ? colors.text.inverse : colors.brand.green },
          ]}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    height:          48,
    paddingHorizontal: 20,
    borderRadius:    12,
    justifyContent:  "center",
    alignItems:      "center",
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  primary:   { backgroundColor: colors.brand.green },
  secondary: {
    backgroundColor: colors.surface.card,
    borderWidth:    1,
    borderColor:    colors.surface.border,
  },
  ghost:    { backgroundColor: "transparent" },
  pressed:  { opacity: 0.85 },
  disabled: { opacity: 0.4 },
});

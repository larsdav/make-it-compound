/**
 * Brand button — primary / secondary / ghost / destructive variants.
 *
 * Loading + disabled states are first-class: when `loading` is true, the
 * label is replaced by a spinner and `onPress` no longer fires.
 */

import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius, shadows } from "@/theme/tokens";

interface Props {
  label:     string;
  onPress?:  () => void;
  variant?:  "primary" | "secondary" | "ghost" | "destructive";
  size?:     "md" | "lg";
  /** Optional leading icon (Ionicons name). */
  icon?:     keyof typeof Ionicons.glyphMap;
  loading?:  boolean;
  disabled?: boolean;
  testID?:   string;
}

export function Button({ label, onPress, variant = "primary", size = "md", icon, loading, disabled, testID }: Props) {
  const isPrimary     = variant === "primary";
  const isGhost       = variant === "ghost";
  const isDestructive = variant === "destructive";
  const isDisabled    = disabled || loading;

  const fg = isPrimary || isDestructive ? colors.text.inverse : colors.brand.green;

  return (
    <Pressable
      testID={testID}
      onPress={isDisabled ? undefined : onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.base,
        size === "lg" && styles.lg,
        isPrimary && styles.primary,
        isDestructive && styles.destructive,
        !isPrimary && !isGhost && !isDestructive && styles.secondary,
        isGhost && styles.ghost,
        (isPrimary || isDestructive) && !isDisabled && shadows.sm,
        pressed && !isDisabled && styles.pressed,
        isDisabled && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.row}>
          {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
          <Text style={[typography.bodyEmphasised, { color: fg }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    height:           48,
    paddingHorizontal: 20,
    borderRadius:     radius.md,
    justifyContent:   "center",
    alignItems:       "center",
  },
  lg:        { height: 54, borderRadius: radius.lg },
  row:       { flexDirection: "row", alignItems: "center", gap: 8 },
  primary:   { backgroundColor: colors.brand.green },
  destructive: { backgroundColor: colors.state.error },
  secondary: {
    backgroundColor: colors.surface.card,
    borderWidth:     1,
    borderColor:     colors.surface.border,
  },
  ghost:    { backgroundColor: "transparent" },
  pressed:  { opacity: 0.85 },
  disabled: { opacity: 0.4 },
});

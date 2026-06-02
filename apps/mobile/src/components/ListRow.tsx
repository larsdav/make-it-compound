import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius } from "@/theme/tokens";

interface Props {
  title:    string;
  subtitle?: string;
  right?:    React.ReactNode;
  onPress?:  () => void;
  testID?:   string;
  /** Trailing chevron when row is navigational. */
  chevron?:  boolean;
  /** Render a thin top divider (use on every row but the first inside a Card). */
  divider?: boolean;
  /** Leading icon chip (Ionicons name). Mirrors the web's rounded icon tile. */
  icon?:     keyof typeof Ionicons.glyphMap;
  /** Icon foreground + chip tint. Defaults to brand green on green-light. */
  iconColor?: string;
  iconBg?:    string;
  /** Arbitrary leading element (e.g. an avatar) — overrides `icon`. */
  leading?:  React.ReactNode;
  /** Tints title red for destructive actions. */
  destructive?: boolean;
}

export function ListRow({
  title, subtitle, right, onPress, testID, chevron, divider,
  icon, iconColor, iconBg, leading, destructive,
}: Props) {
  const chip = leading ?? (icon ? (
    <View style={[styles.chip, iconBg ? { backgroundColor: iconBg } : null]}>
      <Ionicons name={icon} size={18} color={iconColor ?? colors.brand.green} />
    </View>
  ) : null);

  const content = (
    <View style={[styles.row, divider && styles.divider]}>
      {chip}
      <View style={{ flex: 1 }}>
        <Text
          style={[styles.title, destructive && styles.titleDestructive]}
          numberOfLines={1}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={[typography.caption, styles.subtitle]} numberOfLines={1}>{subtitle}</Text>
        ) : null}
      </View>
      {right}
      {chevron ? <Ionicons name="chevron-forward" size={18} color={colors.text.muted} style={styles.chevron} /> : null}
    </View>
  );

  if (!onPress) return content;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
      accessibilityRole="button"
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row:      { paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  divider:  { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  chip: {
    width: 38, height: 38, borderRadius: radius.md,
    backgroundColor: colors.brand.greenLight,
    alignItems: "center", justifyContent: "center",
  },
  title:    { ...typography.body, ...typography.weightMedium, color: colors.text.primary },
  titleDestructive: { color: colors.state.error },
  subtitle: { color: colors.text.muted, marginTop: 2 },
  chevron:  { marginLeft: 2 },
  pressed:  { backgroundColor: colors.surface.subtle },
});

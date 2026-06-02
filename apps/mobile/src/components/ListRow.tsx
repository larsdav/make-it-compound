import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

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
}

export function ListRow({ title, subtitle, right, onPress, testID, chevron, divider }: Props) {
  const content = (
    <View style={[styles.row, divider && styles.divider]}>
      <View style={{ flex: 1 }}>
        <Text style={[typography.body, styles.title]} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={[typography.caption, styles.subtitle]} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {right}
      {chevron ? <Text style={styles.chevron}>›</Text> : null}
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
  title:    { color: colors.text.primary },
  subtitle: { color: colors.text.muted, marginTop: 2 },
  chevron:  { color: colors.text.muted, fontSize: 22, marginLeft: 6 },
  pressed:  { backgroundColor: colors.surface.divider },
});

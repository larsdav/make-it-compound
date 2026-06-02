import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { Button } from "./Button";

interface Props {
  title:    string;
  body?:    string;
  ctaLabel?: string;
  onCtaPress?: () => void;
  /** Optional illustrative icon shown in a tinted circle above the title. */
  icon?:    keyof typeof Ionicons.glyphMap;
}

export function EmptyState({ title, body, ctaLabel, onCtaPress, icon }: Props) {
  return (
    <View style={styles.wrap}>
      {icon ? (
        <View style={styles.iconCircle}>
          <Ionicons name={icon} size={30} color={colors.brand.green} />
        </View>
      ) : null}
      <Text style={[typography.h2, styles.title]}>{title}</Text>
      {body ? <Text style={[typography.body, styles.body]}>{body}</Text> : null}
      {ctaLabel ? (
        <View style={{ marginTop: 20, minWidth: 220 }}>
          <Button label={ctaLabel} onPress={onCtaPress} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:  { flex: 1, justifyContent: "center", alignItems: "center", padding: 32 },
  iconCircle: {
    width: 64, height: 64, borderRadius: 32, marginBottom: 16,
    backgroundColor: colors.brand.greenLight,
    alignItems: "center", justifyContent: "center",
  },
  title: { color: colors.text.primary, textAlign: "center" },
  body:  { color: colors.text.secondary, textAlign: "center", marginTop: 8, maxWidth: 320 },
});

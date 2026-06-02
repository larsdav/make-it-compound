import { StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { Button } from "./Button";

interface Props {
  title:    string;
  body?:    string;
  ctaLabel?: string;
  onCtaPress?: () => void;
}

export function EmptyState({ title, body, ctaLabel, onCtaPress }: Props) {
  return (
    <View style={styles.wrap}>
      <Text style={[typography.h2, styles.title]}>{title}</Text>
      {body ? <Text style={[typography.body, styles.body]}>{body}</Text> : null}
      {ctaLabel ? (
        <View style={{ marginTop: 16, minWidth: 200 }}>
          <Button label={ctaLabel} onPress={onCtaPress} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:  { flex: 1, justifyContent: "center", alignItems: "center", padding: 32 },
  title: { color: colors.brand.green, textAlign: "center" },
  body:  { color: colors.text.secondary, textAlign: "center", marginTop: 8 },
});

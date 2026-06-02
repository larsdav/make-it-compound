/**
 * In-content screen header — the gold eyebrow + bold title + optional
 * subtitle + optional right-aligned action. Mirrors the web's
 * components/app/PageHeader so a scrolled screen opens with the same
 * hierarchy the web pages have.
 *
 * Use at the top of a ScrollView/FlatList header on screens where the native
 * nav header is hidden (or where you want a richer in-body title).
 */

import { StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

interface Props {
  eyebrow?:     string;
  title:        string;
  subtitle?:    string;
  right?:       React.ReactNode;
  style?:       object;
}

export function ScreenHeader({ eyebrow, title, subtitle, right, style }: Props) {
  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.textCol}>
        {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {right ? <View style={styles.action}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:    { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  textCol: { flex: 1, minWidth: 0 },
  eyebrow: { ...typography.overline, color: colors.brand.gold, marginBottom: 4 },
  title:   { ...typography.h1, color: colors.text.primary },
  subtitle:{ ...typography.body, color: colors.text.secondary, marginTop: 4 },
  action:  { flexShrink: 0 },
});

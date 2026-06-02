/**
 * Stat strip — the brand-green-light hero card split into divided columns,
 * mirroring the web dashboard's Net Worth / Safe-to-Spend / … strip. Each
 * column is an eyebrow label over a large tabular-nums value with optional
 * sub-text. Columns are separated by a faint green vertical rule.
 *
 * Keep it to 2–3 columns on a phone; currency values get cramped past that.
 */

import { StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius, shadows } from "@/theme/tokens";

export interface Stat {
  label:       string;
  value:       string;
  sub?:        string;
  valueColor?: string;
}

export function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <View style={[styles.card, shadows.sm]}>
      {stats.map((s, i) => (
        <View key={s.label} style={[styles.col, i > 0 && styles.colDivider]}>
          <Text style={styles.label} numberOfLines={1}>{s.label}</Text>
          <Text
            style={[styles.value, s.valueColor ? { color: s.valueColor } : null]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
          >
            {s.value}
          </Text>
          {s.sub ? <Text style={styles.sub} numberOfLines={1}>{s.sub}</Text> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection:   "row",
    backgroundColor: colors.brand.greenLight,
    borderRadius:    radius.lg,
    borderWidth:     1,
    borderColor:     colors.brand.greenBorder,
  },
  col:        { flex: 1, paddingHorizontal: 16, paddingVertical: 16 },
  colDivider: { borderLeftWidth: 1, borderLeftColor: colors.brand.greenBorder },
  label: { ...typography.overline, color: colors.text.secondary, marginBottom: 6 },
  value: {
    ...typography.h1,
    color: colors.brand.black,
    fontVariant: ["tabular-nums"],
  },
  sub:   { ...typography.caption, color: colors.text.secondary, marginTop: 4 },
});

/**
 * Wealth-building rollup card — the mobile mirror of the web
 * components/app/WealthBuildingCard. "You moved $X toward your future" over a
 * window, with an optional Saved / Invested split.
 *
 * Display-only. Sums the household's saving + investing `flow_role` transfers
 * via GET /api/wealth-building (server lib/wealth-building) — independent of
 * the savings-rate math, so the same dollars read as "saved" here and "not
 * spent" there. The caller should render nothing when totalCents <= 0 so users
 * who've never tagged a wealth-building category never see an empty card
 * (matches the web auto-hide).
 */

import { StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius } from "@/theme/tokens";
import { formatCurrency } from "@/util/format";
import type { WealthBuildingResponse } from "@/api/types";

interface Props {
  totals: WealthBuildingResponse;
}

export function WealthBuildingCard({ totals }: Props) {
  if (totals.totalCents <= 0) return null;

  const windowLabel = totals.monthsBack <= 1
    ? "this month"
    : `over the last ${totals.monthsBack} months`;
  const hasSplit = totals.savingCents > 0 && totals.investingCents > 0;

  return (
    <View style={styles.card} testID="dashboard-wealth-building" accessibilityRole="summary">
      <View style={styles.topRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>Toward your future {windowLabel}</Text>
          <Text style={styles.total} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
            {formatCurrency(totals.totalCents)}
          </Text>
        </View>
        <Text style={styles.emoji} accessibilityElementsHidden>📈</Text>
      </View>

      {hasSplit ? (
        <View style={styles.split}>
          <View style={styles.splitCol}>
            <Text style={styles.splitLabel}>Saved</Text>
            <Text style={styles.splitValue}>{formatCurrency(totals.savingCents)}</Text>
          </View>
          <View style={styles.splitCol}>
            <Text style={styles.splitLabel}>Invested</Text>
            <Text style={styles.splitValue}>{formatCurrency(totals.investingCents)}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.state.successLight,
    borderWidth: 1,
    borderColor: colors.brand.greenBorder,
    borderRadius: radius.lg,
    padding: 18,
  },
  topRow:  { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  heading: { ...typography.captionStrong, color: colors.brand.green },
  total:   { ...typography.display, color: colors.brand.green, marginTop: 4, fontVariant: ["tabular-nums"] },
  emoji:   { fontSize: 22 },
  split:   { flexDirection: "row", gap: 28, marginTop: 16 },
  splitCol:   {},
  splitLabel: { ...typography.caption, color: colors.brand.green, opacity: 0.85 },
  splitValue: { ...typography.bodyEmphasised, color: colors.brand.green, marginTop: 2, fontVariant: ["tabular-nums"] },
});

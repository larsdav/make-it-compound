import { Text } from "react-native";
import { colors } from "../../constants/colors";

export interface TrendChipProps {
  /** This month's value (cents). */
  currentCents: number;
  /** Last month's value (cents) — chip renders nothing when null/undefined. */
  previousCents: number | null | undefined;
  /** Higher-is-worse (spending) by default; flip for net worth etc. */
  increaseIsBad?: boolean;
}

const SAME_BAND_PCT = 5;

/**
 * Month-over-month trend label: "↑ 12% vs last month" / "↓ 8% vs last month"
 * / "≈ same as last month". Red for a bad move, green for a good one,
 * muted for ≈ same. Renders nothing without prior-month data.
 */
export function TrendChip({ currentCents, previousCents, increaseIsBad = true }: TrendChipProps) {
  if (previousCents === null || previousCents === undefined || previousCents <= 0) return null;

  const pct = Math.round(((currentCents - previousCents) / previousCents) * 100);
  if (Math.abs(pct) < SAME_BAND_PCT) {
    return (
      <Text className="font-sans text-xs text-muted-foreground">≈ same as last month</Text>
    );
  }
  const up = pct > 0;
  const bad = increaseIsBad ? up : !up;
  return (
    <Text className="font-sans text-xs font-medium" style={{ color: bad ? colors.danger : colors.success }}>
      {up ? "↑" : "↓"} {Math.abs(pct)}% vs last month
    </Text>
  );
}

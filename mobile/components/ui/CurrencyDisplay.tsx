import { Text, type StyleProp, type TextStyle } from "react-native";
import { formatCurrency } from "@compound/shared";
import { colors } from "../../constants/colors";
import { fontSize } from "../../constants/typography";

export interface CurrencyDisplayProps {
  /** Integer cents. */
  amountCents: number;
  size?: "sm" | "md" | "lg" | "display";
  showSign?: boolean;
  /** Green positive / red negative / neutral zero. */
  colorCoded?: boolean;
  style?: StyleProp<TextStyle>;
}

const SIZE_PT = {
  sm: fontSize.sm,
  md: fontSize.base,
  lg: fontSize.xl,
  display: fontSize.display,
} as const;

export function CurrencyDisplay({
  amountCents,
  size = "md",
  showSign = false,
  colorCoded = false,
  style,
}: CurrencyDisplayProps) {
  const color = !colorCoded
    ? colors.foreground
    : amountCents > 0
      ? colors.success
      : amountCents < 0
        ? colors.danger
        : colors.foreground;

  return (
    <Text
      style={[
        {
          fontFamily: "Inter",
          fontWeight: "600",
          fontSize: SIZE_PT[size],
          color,
          fontVariant: ["tabular-nums"],
        },
        style,
      ]}
    >
      {formatCurrency(amountCents, { showSign })}
    </Text>
  );
}

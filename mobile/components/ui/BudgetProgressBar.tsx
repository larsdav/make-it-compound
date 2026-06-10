import { useEffect } from "react";
import { Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { calcPercentUsed, formatCurrency, getBudgetStatus } from "@compound/shared";
import { colors } from "../../constants/colors";

export interface BudgetProgressBarProps {
  /** Integer cents, matching the API. */
  spentCents: number;
  budgetedCents: number;
  showLabels?: boolean;
}

const STATUS_COLOR = {
  under: colors.primary,
  warning: colors.warning,
  over: colors.danger,
} as const;

/** Envelope progress: <75% brand primary, 75–99% amber, ≥100% red. */
export function BudgetProgressBar({ spentCents, budgetedCents, showLabels = false }: BudgetProgressBarProps) {
  const percent = Math.min(100, calcPercentUsed(spentCents, budgetedCents));
  const status = getBudgetStatus(spentCents, budgetedCents);
  const width = useSharedValue(0);

  useEffect(() => {
    width.value = withTiming(percent, { duration: 400 });
  }, [percent, width]);

  const fillStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }));

  return (
    <View className="w-full">
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: budgetedCents, now: Math.min(spentCents, budgetedCents) }}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <Animated.View
          style={[fillStyle, { backgroundColor: STATUS_COLOR[status], height: "100%", borderRadius: 9999 }]}
        />
      </View>
      {showLabels ? (
        <View className="mt-1 flex-row justify-between">
          <Text className="font-sans text-xs text-muted-foreground">
            {formatCurrency(spentCents)} spent
          </Text>
          <Text className="font-sans text-xs text-muted-foreground">
            of {formatCurrency(budgetedCents)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

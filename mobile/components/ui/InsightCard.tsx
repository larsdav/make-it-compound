import { Text, View } from "react-native";
import type { SpendingInsight } from "@compound/shared";
import { Card } from "./Card";
import { colors } from "../../constants/colors";

export interface InsightCardProps {
  insight: SpendingInsight;
}

/** kind → accent color for the headline. Warnings amber/red, wins green. */
const KIND_COLOR: Record<SpendingInsight["kind"], string> = {
  category_up:    colors.warning,
  merchant_spike: colors.danger,
  category_down:  colors.success,
  budget_pace:    colors.warning,
};

/** One spending-insight tile for the dashboard's horizontal rail. */
export function InsightCard({ insight }: InsightCardProps) {
  return (
    <Card style={{ width: 260, marginRight: 12 }}>
      <View className="flex-row items-center gap-2">
        <Text className="text-xl">{insight.icon}</Text>
        <Text
          className="flex-1 font-sans text-sm font-semibold"
          style={{ color: KIND_COLOR[insight.kind] }}
          numberOfLines={2}
        >
          {insight.headline}
        </Text>
      </View>
      <Text className="mt-2 font-sans text-xs text-muted-foreground" numberOfLines={3}>
        {insight.body}
      </Text>
    </Card>
  );
}

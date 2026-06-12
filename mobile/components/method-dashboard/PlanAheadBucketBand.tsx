import { Text, View } from "react-native";
import { formatCurrency } from "@compound/shared";
import { Card } from "../ui";
import { methodColors } from "../../constants/colors";

/**
 * Plan-ahead (three buckets) framing band for the budget screen — mobile
 * mirror of components/budget/plan-ahead/PlanAheadBucketBand.tsx (web). The
 * envelope list below IS this method's day-to-day surface; the band frames
 * it with the plan the user set up (fixed / day-to-day / sinking funds vs
 * expected income). Colors come from the method palette in
 * constants/colors.ts (the Plan Ahead bucket palette — never reused
 * elsewhere), read inside render because the object is theme-dynamic.
 */

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

export function PlanAheadBucketBand({
  fixedTotalCents,
  daytodayBudgetCents,
  sinkingTotalCents,
  monthlyIncomeCents,
}: {
  fixedTotalCents: number;
  daytodayBudgetCents: number;
  sinkingTotalCents: number;
  monthlyIncomeCents: number | null;
}) {
  const planned = fixedTotalCents + daytodayBudgetCents + sinkingTotalCents;
  if (planned <= 0) return null;
  const income = monthlyIncomeCents ?? 0;
  const base = income > 0 ? income : planned;
  const remainderCents = income > 0 ? income - planned : null;

  const rows = [
    { label: "Fixed Bills",   cents: fixedTotalCents,     color: methodColors.bucketFixed },
    { label: "Day-to-Day",    cents: daytodayBudgetCents, color: methodColors.bucketDaytoday },
    { label: "Sinking Funds", cents: sinkingTotalCents,   color: methodColors.bucketSinking },
  ];

  return (
    <Card style={{ marginBottom: 12 }}>
      <Text className="font-sans text-sm font-semibold text-foreground">Your three buckets</Text>
      <View
        className="mt-3 h-3 flex-row overflow-hidden rounded-full bg-muted"
        accessibilityRole="image"
        accessibilityLabel={`Plan: ${formatCurrency(fixedTotalCents)} fixed, ${formatCurrency(daytodayBudgetCents)} day-to-day, ${formatCurrency(sinkingTotalCents)} sinking funds`}
      >
        {rows.map((r) => (
          <View
            key={r.label}
            style={{ width: `${clampPct((r.cents / base) * 100)}%`, backgroundColor: r.color }}
          />
        ))}
      </View>
      <View className="mt-3 gap-1.5">
        {rows.map((r) => (
          <View key={r.label} className="flex-row items-center gap-2">
            <View
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: r.color }}
            />
            <Text className="flex-1 font-sans text-sm text-muted-foreground" numberOfLines={1}>
              {r.label}
            </Text>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {formatCurrency(r.cents)}
            </Text>
          </View>
        ))}
      </View>
      {remainderCents !== null ? (
        <Text className="mt-2 font-sans text-xs text-muted-foreground">
          {remainderCents >= 0
            ? `Planned ${formatCurrency(planned)} of ${formatCurrency(income)} expected income — ${formatCurrency(remainderCents)} unassigned.`
            : `Planned ${formatCurrency(planned)} against ${formatCurrency(income)} expected income — ${formatCurrency(Math.abs(remainderCents))} over.`}
        </Text>
      ) : null}
    </Card>
  );
}

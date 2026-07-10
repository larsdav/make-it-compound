import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { Card, ProgressArc } from "./ui";
import { colors } from "../constants/colors";

/** Same bands as the web reports list's health-score badge (>=70 success,
 *  40–69 warning, <40 danger). Read `colors` inside render — never snapshot. */
function bandColor(score: number): string {
  if (score >= 70) return colors.success;
  if (score >= 40) return colors.warning;
  return colors.danger;
}

/**
 * Compact dashboard entry point into the Progress surface: a small dial
 * showing the current health score + this week's delta. Tapping opens the
 * full /progress screen. Shares its query key with that screen so this
 * preview's fetch warms the screen's cache.
 *
 * Renders nothing while loading, on error, or before the user has a score
 * yet — the dashboard must not jank waiting on this card, and an empty dial
 * has nothing useful to say.
 */
export function HealthScoreCard() {
  const router = useRouter();

  const progress = useQuery({
    queryKey: queryKeys.progress,
    queryFn: api.progress.get,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const data = progress.data;
  if (progress.isLoading || progress.isError || !data) return null;
  if (typeof data.currentScore !== "number") return null;

  const score = data.currentScore;
  const delta = data.scoreDelta;
  const color = bandColor(score);
  const deltaLabel =
    typeof delta === "number" && delta !== 0
      ? `${delta > 0 ? "↑" : "↓"} ${Math.abs(delta)} point${Math.abs(delta) === 1 ? "" : "s"} this week`
      : "See your streaks, badges, and wins";

  return (
    <View className="px-4">
      <Card onPress={() => router.push("/(app)/progress")}>
        <View className="flex-row items-center" style={{ gap: 14 }}>
          <ProgressArc percent={score} size={64} strokeWidth={7} color={color}>
            <Text className="font-sans text-base font-bold text-foreground">{score}</Text>
          </ProgressArc>
          <View className="flex-1">
            <Text className="font-sans text-sm font-semibold text-foreground">
              Your health score
            </Text>
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">{deltaLabel}</Text>
          </View>
          <Text className="font-sans text-lg" style={{ color: colors.primary }}>
            →
          </Text>
        </View>
      </Card>
    </View>
  );
}

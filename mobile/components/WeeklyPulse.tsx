import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { maybeRequestReview } from "../lib/store-review";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { Card } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * Weekly AI insight + this-week's win, mirrored from the web dashboard's
 * cards. Both are server-cached per week; dismissal persists server-side
 * (KV) so web and mobile stay in sync. Fail-quiet — never blocks the
 * dashboard.
 */
export function WeeklyPulse() {
  const insight = useQuery({
    queryKey: queryKeys.weeklyInsight,
    queryFn: api.insights.latest,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const win = useQuery({
    queryKey: queryKeys.weeklyWin,
    queryFn: api.wins.latest,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });

  const dismissInsight = async () => {
    queryClient.setQueryData(queryKeys.weeklyInsight, (old: unknown) =>
      old ? { ...(old as object), dismissed: true } : old,
    );
    try {
      await api.insights.dismissLatest();
    } catch {
      // Server-side dismissal is best-effort; the optimistic hide stands.
    }
  };
  const dismissWin = async () => {
    queryClient.setQueryData(queryKeys.weeklyWin, (old: unknown) =>
      old ? { ...(old as object), dismissed: true } : old,
    );
    try {
      await api.wins.dismiss();
    } catch {
      // Best-effort.
    }
  };

  const showWin = win.data?.win && !win.data.dismissed;
  const showInsight = insight.data && !insight.data.dismissed && insight.data.insight;

  // Emotional peak: a fresh (undismissed) 🎉 win card is on screen — a good
  // moment to (maybe) ask for a store review. All gating (session minimum,
  // 120-day/version cooldowns, error quiet window) lives in lib/store-review.
  const hasFreshWin = Boolean(showWin);
  useEffect(() => {
    if (hasFreshWin) maybeRequestReview("weekly_win_viewed");
  }, [hasFreshWin]);

  if (!showWin && !showInsight) return null;

  return (
    <View className="mt-5 gap-3 px-4">
      {showWin ? (
        <Card style={{ backgroundColor: colors.muted }}>
          <View className="flex-row items-start justify-between">
            <Text className="flex-1 pr-2 font-sans text-base font-semibold text-foreground">
              🎉 {win.data!.win!.winTitle}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss win"
              onPress={() => void dismissWin()}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32, marginTop: -8, marginRight: -8 }}
            >
              <Text className="font-sans text-lg text-muted-foreground">✕</Text>
            </Pressable>
          </View>
          <Text className="mt-1 font-sans text-sm text-muted-foreground">
            {win.data!.win!.winNarrative}
          </Text>
        </Card>
      ) : null}
      {showInsight ? (
        <Card>
          <View className="flex-row items-start justify-between">
            <Text className="flex-1 pr-2 font-sans text-xs font-semibold uppercase text-muted-foreground">
              ✨ This week
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss insight"
              onPress={() => void dismissInsight()}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32, marginTop: -10, marginRight: -8 }}
            >
              <Text className="font-sans text-lg text-muted-foreground">✕</Text>
            </Pressable>
          </View>
          <Text className="font-sans text-sm text-foreground">{insight.data!.insight}</Text>
          {/* Method badge (web parity) — names the budget method the AI
              summary was framed with. Absent on older servers/caches. */}
          {insight.data!.methodName ? (
            <Text className="mt-1.5 font-sans text-[11px] text-muted-foreground">
              Framed for your {insight.data!.methodName} budget
            </Text>
          ) : null}
        </Card>
      ) : null}
    </View>
  );
}

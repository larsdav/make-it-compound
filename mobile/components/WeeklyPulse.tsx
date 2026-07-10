import { useEffect } from "react";
import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { maybeRequestReview } from "../lib/store-review";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { Card, DismissButton } from "./ui";
import { colors } from "../constants/colors";

/** Shared source of truth for both the card's own render logic and the
 *  dashboard's "For you" carousel (which needs to know whether to reserve a
 *  slide BEFORE this component decides to render null — see index.tsx). Both
 *  callers share the same TanStack Query cache entries, so this never
 *  double-fetches. */
function useWeeklyPulseQueries() {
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
  const showWin = Boolean(win.data?.win && !win.data.dismissed);
  const showInsight = Boolean(insight.data && !insight.data.dismissed && insight.data.insight);
  return { insight, win, showWin, showInsight };
}

/** Whether WeeklyPulse would render anything right now — lets the dashboard
 *  decide whether to allocate a "For you" carousel slide without duplicating
 *  the show/hide logic. */
export function useWeeklyPulseVisible(): boolean {
  const { showWin, showInsight } = useWeeklyPulseQueries();
  return showWin || showInsight;
}

/**
 * Weekly AI insight + this-week's win, mirrored from the web dashboard's
 * cards. Both are server-cached per week; dismissal persists server-side
 * (KV) so web and mobile stay in sync. Fail-quiet — never blocks the
 * dashboard. Sized by its parent (the dashboard's "For you" carousel slide) —
 * carries no outer margin/padding of its own.
 */
export function WeeklyPulse() {
  const { insight, win, showWin, showInsight } = useWeeklyPulseQueries();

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

  // Emotional peak: a fresh (undismissed) 🎉 win card is on screen — a good
  // moment to (maybe) ask for a store review. All gating (session minimum,
  // 120-day/version cooldowns, error quiet window) lives in lib/store-review.
  useEffect(() => {
    if (showWin) maybeRequestReview("weekly_win_viewed");
  }, [showWin]);

  if (!showWin && !showInsight) return null;

  return (
    <View className="gap-3">
      {showWin ? (
        <Card style={{ backgroundColor: colors.muted }}>
          <View className="flex-row items-start justify-between">
            <Text className="flex-1 pr-2 font-sans text-base font-semibold text-foreground">
              🎉 {win.data!.win!.winTitle}
            </Text>
            <DismissButton onPress={() => void dismissWin()} accessibilityLabel="Dismiss win" />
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
            <DismissButton onPress={() => void dismissInsight()} accessibilityLabel="Dismiss insight" />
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

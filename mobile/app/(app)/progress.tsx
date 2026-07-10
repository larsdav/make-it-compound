import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import Svg, { Polyline } from "react-native-svg";
import { formatDate } from "@compound/shared";
import type { ProgressResponse } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { trackEvent } from "@/lib/analytics";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Card, EmptyState, ErrorState } from "@/components/ui";
import { ProgressSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";

type Badge = ProgressResponse["badges"][number];
type ScorePoint = ProgressResponse["scoreHistory"][number];

/** Same bands as the web reports list's health-score badge (>=70 success,
 *  40–69 warning, <40 danger). Read `colors` inside render — never snapshot. */
function bandColor(score: number): string {
  if (score >= 70) return colors.success;
  if (score >= 40) return colors.warning;
  return colors.danger;
}

/** Server-defined badge categories (lib/achievements/badges.ts) — humanized
 *  with a fallback for any future category the client hasn't seen yet. */
const CATEGORY_LABELS: Record<string, string> = {
  journey: "Journey",
  consistency: "Consistency",
  milestones: "Milestones",
};
function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category.charAt(0).toUpperCase() + category.slice(1).replace(/_/g, " ");
}

/** Hand-rolled sparkline (no chart lib — mirrors how ProgressArc draws its
 *  own react-native-svg shapes). Renders nothing with fewer than two points;
 *  measures its own width via onLayout since the card's width varies with
 *  the adaptive content column. */
function ScoreSparkline({ history, color }: { history: ScorePoint[]; color: string }) {
  const [width, setWidth] = useState(0);
  const height = 56;

  if (history.length < 2) return null;

  const scores = history.map((h) => h.score);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const range = max - min || 1;
  const stepX = width > 0 ? width / (history.length - 1) : 0;
  const points = history
    .map((h, i) => `${i * stepX},${height - ((h.score - min) / range) * height}`)
    .join(" ");

  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ width: "100%", height, marginTop: 12 }}
    >
      {width > 0 ? (
        <Svg width={width} height={height}>
          <Polyline
            points={points}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      ) : null}
    </View>
  );
}

/** One dot in the 12-month strip: filled = on budget, outline = over budget,
 *  dim = no data for that month. */
function MonthDot({ status }: { status: boolean | null }) {
  if (status === true) {
    return (
      <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: colors.success }} />
    );
  }
  if (status === false) {
    return (
      <View
        style={{
          width: 14,
          height: 14,
          borderRadius: 7,
          borderWidth: 2,
          borderColor: colors.danger,
        }}
      />
    );
  }
  return <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: colors.muted }} />;
}

function BadgeTile({ badge }: { badge: Badge }) {
  const earned = badge.earnedAt !== null;
  return (
    <View style={{ width: 76, alignItems: "center" }}>
      <View
        className="items-center justify-center rounded-full"
        style={{ width: 56, height: 56, backgroundColor: colors.muted, opacity: earned ? 1 : 0.35 }}
      >
        <Text style={{ fontSize: 26 }}>{badge.emoji}</Text>
      </View>
      <Text
        className="mt-1.5 text-center font-sans text-[11px] font-medium text-foreground"
        numberOfLines={2}
        style={{ opacity: earned ? 1 : 0.35 }}
      >
        {badge.title}
      </Text>
      <Text
        className="text-center font-sans text-[10px] text-muted-foreground"
        numberOfLines={earned ? 1 : 3}
      >
        {earned ? formatDate(badge.earnedAt!) : badge.description}
      </Text>
    </View>
  );
}

/**
 * The Progress surface: weekly health-score trend, tolerance-banded streaks
 * (green weeks, months under budget), the full badge shelf, and recent wins.
 * REST mirror of the web /app/progress page (both read lib/progress via
 * GET /api/progress). Reflective, non-actionable surface — no mutations here.
 */
export default function ProgressScreen() {
  const progress = useQuery({
    queryKey: queryKeys.progress,
    queryFn: api.progress.get,
    staleTime: 5 * 60 * 1000,
  });

  useEffect(() => {
    trackEvent("health_score_viewed");
  }, []);

  if (progress.isLoading) {
    return (
      <Screen>
        <Header title="Progress" />
        <ProgressSkeleton />
      </Screen>
    );
  }
  if (progress.isError || !progress.data) {
    return (
      <Screen>
        <Header title="Progress" />
        <ErrorState onRetry={() => void progress.refetch()} />
      </Screen>
    );
  }

  const p = progress.data;
  const scoreHistory = p.scoreHistory ?? [];
  const badges = p.badges ?? [];
  const wins = p.wins ?? [];
  const greenWeeks = p.greenWeeks ?? { current: 0, best: 0, threshold: 70 };
  const monthsUnderBudget = p.monthsUnderBudget ?? { available: false, current: 0, best: 0, months: [] };

  const hasScore = typeof p.currentScore === "number";
  const scoreColor = hasScore ? bandColor(p.currentScore as number) : colors.mutedForeground;
  const delta = p.scoreDelta;

  const hasAnyData =
    scoreHistory.length > 0 || wins.length > 0 || badges.some((b) => b.earnedAt !== null) || greenWeeks.best > 0;

  // Group badges by category, preserving first-seen order (the server
  // returns them in catalog order: journey, consistency, milestones).
  const badgesByCategory: { category: string; badges: Badge[] }[] = [];
  for (const badge of badges) {
    let group = badgesByCategory.find((g) => g.category === badge.category);
    if (!group) {
      group = { category: badge.category, badges: [] };
      badgesByCategory.push(group);
    }
    group.badges.push(badge);
  }

  return (
    <Screen>
      <Header title="Progress" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 16 }}
        refreshControl={
          <RefreshControl
            refreshing={progress.isRefetching}
            onRefresh={() => void progress.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {p.memberSince ? (
          <Text className="-mt-2 font-sans text-xs text-muted-foreground">
            Member since {formatDate(p.memberSince)}
          </Text>
        ) : null}

        {!hasAnyData ? (
          <EmptyState
            icon="🌱"
            title="Your Progress Starts Here"
            body="Keep budgeting and checking in — your health score, streaks, and badges start filling in within a couple of weeks."
          />
        ) : (
          <>
            {/* Score block */}
            <Card>
              <View className="flex-row items-center justify-between">
                <Text className="font-sans text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                  Health score
                </Text>
                {hasScore && typeof delta === "number" && delta !== 0 ? (
                  <View className="rounded-full px-2.5 py-1" style={{ backgroundColor: colors.muted }}>
                    <Text
                      className="font-sans text-xs font-semibold"
                      style={{ color: delta > 0 ? colors.success : colors.danger }}
                    >
                      {delta > 0 ? "↑" : "↓"} {Math.abs(delta)} this week
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text className="mt-1 font-sans text-4xl font-bold" style={{ color: scoreColor }}>
                {hasScore ? p.currentScore : "—"}
                <Text className="font-sans text-base font-medium text-muted-foreground">/100</Text>
              </Text>
              <ScoreSparkline history={scoreHistory} color={scoreColor} />
            </Card>

            {/* Streak: weeks in the green */}
            <Card>
              <Text className="font-sans text-xs font-semibold text-muted-foreground">
                Weeks in the green
              </Text>
              <Text className="mt-2 font-sans text-2xl font-bold text-foreground">
                {greenWeeks.current}
              </Text>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Best streak {greenWeeks.best} · {greenWeeks.threshold}+ counts as green
              </Text>
            </Card>

            {/* Streak: months under budget, merged with the dot-grid history */}
            {monthsUnderBudget.available ? (
              <Card>
                <View className="flex-row items-center justify-between">
                  <Text className="font-sans text-xs font-semibold text-muted-foreground">
                    Months under budget
                  </Text>
                  <Text className="font-sans text-xs text-muted-foreground">
                    Best {monthsUnderBudget.best}
                  </Text>
                </View>
                <Text className="mt-1 font-sans text-2xl font-bold text-foreground">
                  {monthsUnderBudget.current}
                </Text>
                {monthsUnderBudget.months.length > 0 ? (
                  <>
                    <Text className="mb-2 mt-4 font-sans text-xs font-semibold text-muted-foreground">
                      Last {monthsUnderBudget.months.length} months
                    </Text>
                    <View className="flex-row flex-wrap" style={{ gap: 10 }}>
                      {monthsUnderBudget.months.map((m) => (
                        <MonthDot key={m.month} status={m.onBudget} />
                      ))}
                    </View>
                    <Text className="mt-3 font-sans text-xs text-muted-foreground">
                      A skipped or over-budget month doesn&apos;t erase the streak that came
                      before it — every month you show up counts.
                    </Text>
                  </>
                ) : null}
              </Card>
            ) : null}

            {/* Badge shelf */}
            {badges.length > 0 ? (
              <View>
                <Text className="mb-2 font-sans text-base font-semibold text-foreground">
                  Badges
                </Text>
                <View style={{ gap: 16 }}>
                  {badgesByCategory.map((group) => (
                    <View key={group.category}>
                      <Text className="mb-2 font-sans text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {categoryLabel(group.category)}
                      </Text>
                      <View className="flex-row flex-wrap" style={{ gap: 12 }}>
                        {group.badges.map((b) => (
                          <BadgeTile key={b.key} badge={b} />
                        ))}
                      </View>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* Recent wins */}
            <View>
              <Text className="mb-2 font-sans text-base font-semibold text-foreground">
                Recent wins
              </Text>
              {wins.length === 0 ? (
                <Card>
                  <Text className="font-sans text-sm text-muted-foreground">
                    No wins recorded yet — they&apos;ll show up here as Compound spots them.
                  </Text>
                </Card>
              ) : (
                <View style={{ gap: 10 }}>
                  {wins.map((w, i) => (
                    <Card key={`${w.weekStart}-${i}`}>
                      <Text className="font-sans text-sm font-semibold text-foreground">
                        🎉 {w.winTitle}
                      </Text>
                      <Text className="mt-1 font-sans text-sm text-muted-foreground">
                        {w.winNarrative}
                      </Text>
                      <Text className="mt-1.5 font-sans text-[11px] text-muted-foreground">
                        Week of {formatDate(w.weekStart)}
                      </Text>
                    </Card>
                  ))}
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

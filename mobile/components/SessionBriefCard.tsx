import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { Badge, Card, Skeleton } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * AI pre-session brief on the coach's client dashboard — the mobile mirror
 * of the web client page's session-brief card. Server caches for 4h;
 * "Refresh" forces a regenerate (rate-limited server-side).
 */
export function SessionBriefCard({ clientId }: { clientId: string }) {
  const [expanded, setExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const brief = useQuery({
    queryKey: queryKeys.coach.clients.sessionBrief(clientId),
    queryFn: () => api.coach.getSessionBrief(clientId),
    enabled: clientId.length > 0,
    staleTime: 30 * 60 * 1000,
  });

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const fresh = await api.coach.getSessionBrief(clientId, true);
      queryClient.setQueryData(queryKeys.coach.clients.sessionBrief(clientId), fresh);
    } catch {
      // Best-effort — the cached brief stays on screen.
    } finally {
      setRefreshing(false);
    }
  };

  if (brief.isLoading) {
    return (
      <Card style={{ marginBottom: 12 }}>
        <Skeleton width={140} height={14} />
        <View className="mt-3 gap-2">
          <Skeleton width="100%" height={12} />
          <Skeleton width="80%" height={12} />
        </View>
      </Card>
    );
  }
  // The brief is an enhancement, not core data — fail quiet.
  if (brief.isError || !brief.data) return null;

  const b = brief.data.brief;
  const topics = b.suggestedTopics.slice(0, 3);

  return (
    <Card style={{ marginBottom: 12 }}>
      <View className="flex-row items-center justify-between">
        <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
          ✨ Session brief
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh session brief"
          onPress={() => void refresh()}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm text-primary">{refreshing ? "…" : "↻"}</Text>
        </Pressable>
      </View>

      <Text className="font-sans text-sm text-foreground">{b.topInsight}</Text>

      {b.daysSinceLastSession !== null ? (
        <Text className="mt-1 font-sans text-xs text-muted-foreground">
          Last session {b.daysSinceLastSession} {b.daysSinceLastSession === 1 ? "day" : "days"} ago
        </Text>
      ) : (
        <Text className="mt-1 font-sans text-xs text-muted-foreground">
          First session with this client
        </Text>
      )}

      {topics.length > 0 ? (
        <View className="mt-3">
          <Text className="mb-1 font-sans text-xs font-semibold text-muted-foreground">
            Conversation starters
          </Text>
          {topics.map((t) => (
            <Text key={t} className="mt-1 font-sans text-sm text-foreground">
              · {t}
            </Text>
          ))}
        </View>
      ) : null}

      {expanded ? (
        <View className="mt-3">
          {b.categoryAlerts.length > 0 ? (
            <View className="mb-2">
              <Text className="mb-1 font-sans text-xs font-semibold text-muted-foreground">
                Category alerts
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {b.categoryAlerts.slice(0, 4).map((a) => (
                  <Badge
                    key={a.category}
                    label={`${a.category} ${a.status === "over" ? "+" : "−"}${Math.abs(Math.round(a.percentDiff))}%`}
                    variant={a.status === "over" ? "danger" : "success"}
                  />
                ))}
              </View>
            </View>
          ) : null}
          {b.goalProgress.length > 0 ? (
            <View className="mb-2">
              <Text className="mb-1 font-sans text-xs font-semibold text-muted-foreground">
                Goals
              </Text>
              {b.goalProgress.slice(0, 3).map((g) => (
                <Text key={g.title} className="mt-0.5 font-sans text-sm text-foreground">
                  {g.title}: {formatCurrency(g.currentAmount, { compact: true })} of{" "}
                  {formatCurrency(g.targetAmount, { compact: true })} ({g.percentComplete}%)
                </Text>
              ))}
            </View>
          ) : null}
          {b.recentWins.length > 0 ? (
            <View>
              <Text className="mb-1 font-sans text-xs font-semibold text-muted-foreground">
                Recent wins
              </Text>
              {b.recentWins.slice(0, 2).map((w) => (
                <Text key={w} className="mt-0.5 font-sans text-sm text-foreground">
                  🎉 {w}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        onPress={() => setExpanded((e) => !e)}
        className="mt-1 active:opacity-70"
        style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
      >
        <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
          {expanded ? "Show less" : "Show more"}
        </Text>
      </Pressable>
    </Card>
  );
}

/**
 * Goals list. Each goal card shows progress bar + current/target.
 * Tap → detail; "+" → /goals/new.
 */

import { Pressable, RefreshControl, StyleSheet, Text, View, ScrollView } from "react-native";
import { Link, Stack, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ProgressBar } from "@/components/ProgressBar";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { radius } from "@/theme/tokens";
import { listGoals } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { Goal } from "@/api/types";
import { formatCurrency } from "@/util/format";

export default function GoalsScreen() {
  const router = useRouter();
  const query = useQuery({
    queryKey: qk.goals,
    queryFn:  () => listGoals().then((r) => r.goals),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Goals" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load goals."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerShown: true, title: "Goals",
          headerRight: () => (
            <Link href="/(app)/goals/new" asChild>
              <Pressable hitSlop={12} accessibilityLabel="New goal" testID="goals-add" style={styles.addBtn}>
                <Ionicons name="add" size={22} color={colors.text.inverse} />
              </Pressable>
            </Link>
          ),
        }}
      />

      {query.isLoading ? (
        <View style={styles.skel}><SkeletonList rows={4} /></View>
      ) : (query.data?.length ?? 0) === 0 ? (
        <EmptyState
          icon="flag-outline"
          title="No Goals Yet"
          body="Set a goal — emergency fund, vacation, big purchase — and track contributions."
          ctaLabel="Create your first goal"
          onCtaPress={() => router.push("/(app)/goals/new")}
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          {(query.data ?? []).map((g) => <GoalCard key={g.id} goal={g} />)}
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

function GoalCard({ goal }: { goal: Goal }) {
  const router  = useRouter();
  const pct     = goal.percentComplete / 100;
  const remain  = Math.max(0, goal.targetAmount - goal.currentAmount);
  const done    = goal.status === "completed";
  const offTrack = goal.projection.onTrack === false;

  return (
    <Pressable
      onPress={() => router.push({ pathname: "/(app)/goals/[id]", params: { id: goal.id } })}
      testID={`goal-${goal.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${goal.title}, ${formatCurrency(goal.currentAmount)} of ${formatCurrency(goal.targetAmount)}${done ? ", done" : ""}. Tap for details.`}
    >
      <Card style={styles.goalCard}>
        <View style={styles.goalHead}>
          <View style={styles.goalEmojiChip}>
            <Text style={styles.goalEmoji}>{goal.emoji ?? "🎯"}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]} numberOfLines={1}>
              {goal.title}
            </Text>
            <Text style={[typography.caption, { color: colors.text.muted, marginTop: 2 }]}>
              {formatCurrency(goal.currentAmount)} of {formatCurrency(goal.targetAmount)}
              {goal.accountId ? " · auto-tracked" : ""}
            </Text>
          </View>
          {done ? (
            <Text style={styles.doneBadge}>Done</Text>
          ) : offTrack ? (
            <Text style={styles.offTrackBadge}>Behind</Text>
          ) : (
            <Text style={[typography.caption, { color: colors.text.muted }]}>
              {formatCurrency(remain)} to go
            </Text>
          )}
        </View>
        <View style={{ marginTop: 12 }}>
          <ProgressBar
            value={pct}
            color={done ? colors.state.success : goal.color || colors.brand.green}
            height={10}
          />
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  addBtn:     { width: 34, height: 34, borderRadius: 17, marginRight: 12, backgroundColor: colors.brand.green, alignItems: "center", justifyContent: "center" },
  list:       { paddingVertical: 16, gap: 12 },
  skel:       { paddingTop: 12 },
  goalCard:   { padding: 16 },
  goalHead:   { flexDirection: "row", alignItems: "center", gap: 12 },
  goalEmojiChip: { width: 42, height: 42, borderRadius: radius.md, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  goalEmoji:  { fontSize: 22 },
  doneBadge:  { color: colors.state.success, backgroundColor: colors.state.successLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, fontSize: 11, fontFamily: fontFamily.semibold, overflow: "hidden" },
  offTrackBadge: { color: colors.brand.gold, backgroundColor: colors.state.warnLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, fontSize: 11, fontFamily: fontFamily.semibold, overflow: "hidden" },
  errorWrap:  { flex: 1, justifyContent: "center" },
});

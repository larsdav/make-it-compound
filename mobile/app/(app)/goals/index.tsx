import { useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import type { Goal } from "@compound/shared";
import { formatCurrency, formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { GoalFormSheet } from "@/components/GoalFormSheet";
import {
  Badge,
  BudgetProgressBar,
  Button,
  Card,
  EmptyState,
  ErrorState,
} from "@/components/ui";
import { CardListSkeleton } from "@/components/skeletons";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { colors } from "@/constants/colors";

const GOAL_TYPE_LABEL: Record<Goal["type"], string> = {
  savings: "Savings",
  emergency_fund: "Emergency fund",
  sinking_fund: "Sinking fund",
  debt_payoff: "Debt payoff",
};


function GoalRow({ goal, onPress }: { goal: Goal; onPress: () => void }) {
  const done = goal.status === "completed";
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="active:opacity-70">
      <Card style={{ marginBottom: 12 }}>
        <View className="flex-row items-center justify-between">
          <View className="flex-1 flex-row items-center gap-2 pr-2">
            <Text className="text-2xl">{goal.emoji ?? "🎯"}</Text>
            <View className="flex-1">
              <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
                {goal.title}
              </Text>
              <Text className="font-sans text-xs text-muted-foreground">
                {GOAL_TYPE_LABEL[goal.type]}
              </Text>
            </View>
          </View>
          {done ? (
            <Badge label="Completed" variant="success" />
          ) : goal.projection.onTrack === false ? (
            <Badge label="Behind" variant="warning" />
          ) : goal.projection.onTrack === true ? (
            <Badge label="On track" variant="success" />
          ) : null}
        </View>
        <View className="mt-3">
          <BudgetProgressBar spentCents={goal.currentAmount} budgetedCents={goal.targetAmount} />
        </View>
        <View className="mt-2 flex-row items-center justify-between">
          <Text className="font-sans text-sm text-foreground">
            {formatCurrency(goal.currentAmount, { compact: true })}
            <Text className="text-muted-foreground">
              {" "}of {formatCurrency(goal.targetAmount, { compact: true })}
            </Text>
          </Text>
          <Text className="font-sans text-sm font-medium text-foreground">
            {goal.percentComplete}%
          </Text>
        </View>
        {!done && goal.projection.forecastDate ? (
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            On pace to finish {formatDate(goal.projection.forecastDate)}
            {goal.targetDate ? ` · target ${formatDate(goal.targetDate)}` : ""}
          </Text>
        ) : null}
      </Card>
    </Pressable>
  );
}

export default function GoalsScreen() {
  const router = useRouter();
  const bm = useBudgetMethod();
  const [createOpen, setCreateOpen] = useState(false);
  const goals = useQuery({
    queryKey: queryKeys.goals.all,
    queryFn: api.goals.list,
    staleTime: 5 * 60 * 1000,
  });

  if (goals.isLoading) {
    return (
      <Screen>
        <Header title="Goals" />
        <CardListSkeleton label="Loading goals" progress />
      </Screen>
    );
  }
  if (goals.isError) {
    return (
      <Screen>
        <Header title="Goals" />
        <ErrorState onRetry={() => void goals.refetch()} />
      </Screen>
    );
  }

  const rows = goals.data?.goals ?? [];

  return (
    <Screen>
      <Header title="Goals" />
      <FlashList
        data={rows}
        keyExtractor={(g) => g.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={goals.isRefetching}
            onRefresh={() => void goals.refetch()}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          // Method tie-in (web parity): PYF's savings target is the method's
          // built-in first goal — surface it so the user doesn't create a
          // duplicate manual goal. Absent on older servers (optional field).
          bm.method === "pay_yourself_first" &&
          bm.isSetupComplete &&
          (bm.payYourselfFirst?.savingsTargetCents ?? 0) > 0 ? (
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-xs font-semibold uppercase tracking-wider text-primary">
                Your built-in first goal
              </Text>
              <Text className="mt-1 font-sans text-sm text-foreground">
                Your budget method already saves{" "}
                <Text className="font-semibold">
                  {formatCurrency(bm.payYourselfFirst!.savingsTargetCents)}/month
                </Text>{" "}
                first, before anything else. Goals you add below stack on top of it.
              </Text>
            </Card>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            icon="🎯"
            title="No goals yet"
            body="Give your money a destination — an emergency fund, a trip, a down payment — and watch it fill up."
            action={{ label: "Create your first goal", onPress: () => setCreateOpen(true) }}
          />
        }
        renderItem={({ item }) => (
          <GoalRow goal={item} onPress={() => router.push(`/(app)/goals/${item.id}`)} />
        )}
      />
      {rows.length > 0 ? (
        <View className="absolute bottom-3 left-4 right-4">
          <Button onPress={() => setCreateOpen(true)}>New goal</Button>
        </View>
      ) : null}
      <GoalFormSheet isOpen={createOpen} onClose={() => setCreateOpen(false)} />
    </Screen>
  );
}

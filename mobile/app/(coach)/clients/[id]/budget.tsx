import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  calcPercentUsed,
  currentMonthKey,
  formatCurrency,
  monthLabel,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  BudgetProgressBar,
  Card,
  CategoryCard,
  EmptyState,
  ErrorState,
  Skeleton,
  type BudgetCategoryView,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const LOOKBACK_MONTHS = 12;

function monthDiff(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (ay - by) * 12 + (am - bm);
}

function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function daysLeftInMonth(key: string): number {
  const now = new Date();
  if (key !== currentMonthKey(now)) return 0;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return Math.max(1, lastDay - now.getDate() + 1);
}

/**
 * Read-only coach view of one client's budget — the consumer budget screen
 * with all editing removed (no add, no edit, no archive, no swipe), plus
 * local-only "discussion point" flags the coach can toggle per category as
 * a note-to-self for the session (never synced to the API).
 */
export default function ClientBudgetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const clientId = id ?? "";
  const currentMonth = currentMonthKey();
  const [month, setMonth] = useState(currentMonth);
  const [flagged, setFlagged] = useState<Set<string>>(new Set());

  const monthParam = `${month}-01`;
  const budget = useQuery({
    queryKey: queryKeys.coach.clients.budget(clientId, month),
    queryFn: () => api.coach.getClientBudget(clientId, monthParam),
    enabled: clientId.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  // The CLIENT's categories — ids are per-user, so only the client-scoped
  // mirror can resolve the names/icons on their budget rows.
  const categoriesQuery = useQuery({
    queryKey: queryKeys.coach.clients.categories(clientId),
    queryFn: () => api.coach.getClientCategories(clientId),
    enabled: clientId.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const catById = useMemo(
    () => new Map((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const rows: BudgetCategoryView[] = useMemo(() => {
    const list = (budget.data?.budgets ?? []).map((b) => ({
      categoryId: b.categoryId,
      name: catById.get(b.categoryId)?.name ?? "Category",
      icon: catById.get(b.categoryId)?.icon ?? null,
      spentCents: b.spentCents,
      budgetedCents: b.amountCents + b.rolloverCents,
      previousMonthSpentCents: b.previousMonthSpentCents,
    }));
    return list.sort((a, b) => {
      const pa = calcPercentUsed(a.spentCents, a.budgetedCents);
      const pb = calcPercentUsed(b.spentCents, b.budgetedCents);
      const overA = pa >= 100 ? 1 : 0;
      const overB = pb >= 100 ? 1 : 0;
      if (overA !== overB) return overB - overA;
      return pb - pa;
    });
  }, [budget.data, catById]);

  const totalSpent = rows.reduce((s, r) => s + r.spentCents, 0);
  const totalBudgeted = rows.reduce((s, r) => s + r.budgetedCents, 0);
  const remaining = totalBudgeted - totalSpent;
  const daysLeft = daysLeftInMonth(month);
  const insights = rows.filter((r) => {
    const pct = calcPercentUsed(r.spentCents, r.budgetedCents);
    return pct > 90 && pct < 100 && daysLeft > 7;
  });

  const atOldestMonth = monthDiff(currentMonth, month) >= LOOKBACK_MONTHS;
  const atCurrentMonth = month === currentMonth;

  const toggleFlag = (categoryId: string) =>
    setFlagged((s) => {
      const next = new Set(s);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });

  return (
    <Screen>
      <Header title="Client budget" />

      {/* Month selector */}
      <View className="flex-row items-center justify-between px-4 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Previous month"
          disabled={atOldestMonth}
          onPress={() => setMonth((m) => shiftMonth(m, -1))}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, opacity: atOldestMonth ? 0.3 : 1 }}
        >
          <Text className="font-sans text-2xl text-primary">‹</Text>
        </Pressable>
        <Text className="font-sans text-lg font-semibold text-foreground">{monthLabel(month)}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next month"
          disabled={atCurrentMonth}
          onPress={() => setMonth((m) => shiftMonth(m, 1))}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, opacity: atCurrentMonth ? 0.3 : 1 }}
        >
          <Text className="font-sans text-2xl text-primary">›</Text>
        </Pressable>
      </View>

      {budget.isLoading ? (
        <View className="gap-4 px-4">
          <Card>
            <Skeleton width="100%" height={12} borderRadius={6} />
            <View className="mt-3 flex-row justify-between">
              <Skeleton width={140} height={12} />
              <Skeleton width={90} height={12} />
            </View>
          </Card>
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} width="100%" height={92} borderRadius={16} />
          ))}
        </View>
      ) : budget.isError ? (
        <ErrorState onRetry={() => void budget.refetch()} />
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(r) => r.categoryId}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          refreshControl={
            <RefreshControl
              refreshing={budget.isRefetching}
              onRefresh={() => void budget.refetch()}
              tintColor={colors.primary}
            />
          }
          ListHeaderComponent={
            <View>
              <Card style={{ marginBottom: 12 }}>
                <View style={{ height: 12, justifyContent: "center" }}>
                  <BudgetProgressBar spentCents={totalSpent} budgetedCents={totalBudgeted} />
                </View>
                <Text className="mt-2 font-sans text-sm text-muted-foreground">
                  {formatCurrency(totalSpent)} spent of {formatCurrency(totalBudgeted)} budgeted
                </Text>
                <Text
                  className="mt-0.5 font-sans text-sm font-semibold"
                  style={{ color: remaining >= 0 ? colors.primary : colors.danger }}
                >
                  {formatCurrency(Math.abs(remaining))} {remaining >= 0 ? "remaining" : "over"}
                </Text>
              </Card>
              {insights.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
                  {insights.map((r) => (
                    <View
                      key={r.categoryId}
                      className="mr-3 rounded-2xl px-4 py-3"
                      style={{ backgroundColor: colors.warningSurface }}
                    >
                      <Text className="font-sans text-sm" style={{ color: colors.warning }}>
                        {r.name} is {Math.round(calcPercentUsed(r.spentCents, r.budgetedCents))}%
                        spent with {daysLeft} days left
                      </Text>
                    </View>
                  ))}
                </ScrollView>
              ) : null}
              {flagged.size > 0 ? (
                <Text className="mb-2 font-sans text-xs text-muted-foreground">
                  🔖 {flagged.size} discussion point{flagged.size === 1 ? "" : "s"} flagged for your
                  session (saved on this device only)
                </Text>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            <EmptyState
              icon="💰"
              title={`No budget for ${monthLabel(month)}`}
              body="This client hasn't set any category targets for this month."
            />
          }
          renderItem={({ item }) => (
            <View className="flex-row items-center">
              {/* Discussion-point flag — local note-to-self, never synced */}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: flagged.has(item.categoryId) }}
                accessibilityLabel={
                  flagged.has(item.categoryId)
                    ? `Remove discussion point for ${item.name}`
                    : `Flag ${item.name} as a discussion point`
                }
                onPress={() => toggleFlag(item.categoryId)}
                className="items-center justify-center active:opacity-70"
                style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET, marginBottom: 10 }}
              >
                <Text className="text-base" style={{ opacity: flagged.has(item.categoryId) ? 1 : 0.25 }}>
                  🔖
                </Text>
              </Pressable>
              <View className="flex-1">
                <CategoryCard variant="full" category={item} readOnly />
              </View>
            </View>
          )}
        />
      )}
    </Screen>
  );
}

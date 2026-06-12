import { useMemo } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { currentMonthKey, formatCurrency, monthLabel } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Card, EmptyState, ErrorState } from "@/components/ui";
import { MethodLensCard } from "@/components/method-dashboard";
import { ChartReportSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";

/**
 * Spend analytics — cash-flow trend from the stored monthly reports (server
 * truth, no client paging) + this month's category breakdown from the budget
 * rows (same envelope math as the budget screen). Bars are plain Views —
 * consistent with the repo's no-chart-library decision.
 */
export default function AnalyticsScreen() {
  const month = currentMonthKey();

  const reports = useQuery({
    queryKey: queryKeys.reports.all,
    queryFn: api.reports.list,
    staleTime: 60 * 60 * 1000,
  });
  const budget = useQuery({
    queryKey: queryKeys.budget.month(month),
    queryFn: () => api.budget.get(`${month}-01`),
    staleTime: 10 * 60 * 1000,
  });
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 10 * 60 * 1000,
  });

  const trend = useMemo(
    () => (reports.data?.reports ?? []).slice(0, 6).reverse(),
    [reports.data],
  );
  const maxFlow = Math.max(
    1,
    ...trend.flatMap((r) => [r.totalIncomeCents, r.totalSpentCents]),
  );

  const catById = useMemo(
    () => new Map((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );
  const breakdown = useMemo(() => {
    const rows = (budget.data?.budgets ?? [])
      .map((b) => ({
        categoryId: b.categoryId,
        name: catById.get(b.categoryId)?.name ?? "Category",
        icon: catById.get(b.categoryId)?.icon ?? null,
        spentCents: b.spentCents,
      }))
      .filter((r) => r.spentCents > 0)
      .sort((a, b) => b.spentCents - a.spentCents);
    return rows.slice(0, 10);
  }, [budget.data, catById]);
  const maxSpend = Math.max(1, ...breakdown.map((r) => r.spentCents));
  const totalSpend = (budget.data?.budgets ?? []).reduce((s, b) => s + b.spentCents, 0);

  const isLoading = reports.isLoading || budget.isLoading || categoriesQuery.isLoading;
  const isError = reports.isError || budget.isError;

  if (isLoading) {
    return (
      <Screen>
        <Header title="Analytics" />
        <ChartReportSkeleton label="Loading analytics" chartHeight={200} stats={0} rows={5} />
      </Screen>
    );
  }
  if (isError) {
    return (
      <Screen>
        <Header title="Analytics" />
        <ErrorState onRetry={() => { void reports.refetch(); void budget.refetch(); }} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Analytics" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={reports.isRefetching || budget.isRefetching}
            onRefresh={() => {
              void reports.refetch();
              void budget.refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {/* Method lens (web parity) — current-month spending in the budget
            method's own terms; renders nothing when not applicable. */}
        <MethodLensCard />

        {/* Cash-flow trend */}
        <Text className="mb-2 font-sans text-base font-semibold text-foreground">
          Cash flow
        </Text>
        {trend.length === 0 ? (
          <Card>
            <EmptyState
              icon="📊"
              title="Trends start next month"
              body="Cash-flow history fills in as monthly reports are generated — your first lands at the start of next month."
            />
          </Card>
        ) : (
          <Card>
            <View className="h-[150px] flex-row items-end justify-between gap-2">
              {trend.map((r) => (
                <View key={r.month} className="flex-1 items-center">
                  <View className="w-full flex-row items-end justify-center gap-0.5">
                    <View
                      className="flex-1 rounded-t-sm"
                      style={{
                        height: Math.max(3, (r.totalIncomeCents / maxFlow) * 120),
                        backgroundColor: colors.primary,
                      }}
                    />
                    <View
                      className="flex-1 rounded-t-sm"
                      style={{
                        height: Math.max(3, (r.totalSpentCents / maxFlow) * 120),
                        backgroundColor: colors.accent,
                      }}
                    />
                  </View>
                  <Text className="mt-1 font-sans text-[9px] text-muted-foreground">
                    {r.label.slice(0, 3)}
                  </Text>
                </View>
              ))}
            </View>
            <View className="mt-3 flex-row justify-center gap-4 border-t border-border pt-2">
              <View className="flex-row items-center gap-1.5">
                <View className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors.primary }} />
                <Text className="font-sans text-xs text-muted-foreground">In</Text>
              </View>
              <View className="flex-row items-center gap-1.5">
                <View className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors.accent }} />
                <Text className="font-sans text-xs text-muted-foreground">Out</Text>
              </View>
            </View>
          </Card>
        )}

        {/* Category breakdown */}
        <Text className="mb-2 mt-5 font-sans text-base font-semibold text-foreground">
          Where {monthLabel(month)} went
        </Text>
        {breakdown.length === 0 ? (
          <Card>
            <Text className="py-4 text-center font-sans text-sm text-muted-foreground">
              No categorized spending yet this month.
            </Text>
          </Card>
        ) : (
          <Card>
            {breakdown.map((r, i) => (
              <View key={r.categoryId} className={i > 0 ? "mt-3" : ""}>
                <View className="flex-row items-center justify-between">
                  <Text className="flex-1 pr-2 font-sans text-sm text-foreground" numberOfLines={1}>
                    {r.icon ?? "📊"} {r.name}
                  </Text>
                  <Text className="font-sans text-xs text-muted-foreground">
                    {formatCurrency(r.spentCents, { compact: true })} ·{" "}
                    {totalSpend > 0 ? Math.round((r.spentCents / totalSpend) * 100) : 0}%
                  </Text>
                </View>
                <View className="mt-1 h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                  <View
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(2, (r.spentCents / maxSpend) * 100)}%`,
                      backgroundColor: colors.primary,
                    }}
                  />
                </View>
              </View>
            ))}
          </Card>
        )}
      </ScrollView>
    </Screen>
  );
}

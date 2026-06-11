import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency, monthLabel } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Card, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const HISTORY_MONTHS = 12;

/** Account types whose balance counts against net worth (mirrors the
 *  dashboard's live calculation). */
const LIABILITY_TYPES = new Set(["credit", "loan"]);

export default function NetWorthScreen() {
  const history = useQuery({
    queryKey: queryKeys.netWorthHistory,
    queryFn: () => api.netWorth.snapshots(HISTORY_MONTHS),
    staleTime: 30 * 60 * 1000,
  });
  const milestone = useQuery({
    queryKey: queryKeys.netWorthMilestone,
    queryFn: api.milestones.netWorth,
    staleTime: 60 * 60 * 1000,
  });
  // Live split (assets vs debts) from current account balances.
  const dashboard = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.mobile.dashboard,
    staleTime: 15 * 60 * 1000,
  });

  const dismissMilestone = async (key: string) => {
    try {
      await api.milestones.dismissNetWorth(key);
    } finally {
      void queryClient.invalidateQueries({ queryKey: queryKeys.netWorthMilestone });
    }
  };

  if (history.isLoading) {
    return (
      <Screen>
        <Header title="Net worth" />
        <View className="gap-3 px-4 pt-2">
          <Skeleton width="100%" height={140} borderRadius={16} />
          <Skeleton width="100%" height={220} borderRadius={16} />
        </View>
      </Screen>
    );
  }
  if (history.isError) {
    return (
      <Screen>
        <Header title="Net worth" />
        <ErrorState onRetry={() => void history.refetch()} />
      </Screen>
    );
  }

  const rows = history.data?.history ?? [];
  const latest = rows[rows.length - 1] ?? null;
  const previous = rows.length > 1 ? rows[rows.length - 2] : null;
  const delta = latest && previous ? latest.netWorthCents - previous.netWorthCents : null;

  const accounts = dashboard.data?.accounts ?? [];
  const assetsCents = accounts
    .filter((a) => !LIABILITY_TYPES.has(a.type))
    .reduce((s, a) => s + a.currentBalanceCents, 0);
  const debtsCents = accounts
    .filter((a) => LIABILITY_TYPES.has(a.type))
    .reduce((s, a) => s + Math.abs(a.currentBalanceCents), 0);

  // Bar scale: handle negative net worth by anchoring bars to the range.
  const values = rows.map((r) => r.netWorthCents);
  const maxVal = Math.max(0, ...values);
  const minVal = Math.min(0, ...values);
  const range = Math.max(1, maxVal - minVal);

  const banner = milestone.data?.milestone ?? null;
  const showBanner = banner !== null && milestone.data?.dismissed === false;

  return (
    <Screen>
      <Header title="Net worth" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={history.isRefetching}
            onRefresh={() => {
              void history.refetch();
              void milestone.refetch();
              void dashboard.refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {showBanner && banner ? (
          <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
            <View className="flex-row items-start justify-between">
              <Text className="flex-1 pr-2 font-sans text-base font-semibold text-foreground">
                🏆 {banner.title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss milestone"
                onPress={() => void dismissMilestone(banner.key)}
                className="items-center justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32, marginTop: -8, marginRight: -8 }}
              >
                <Text className="font-sans text-lg text-muted-foreground">✕</Text>
              </Pressable>
            </View>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">{banner.narrative}</Text>
          </Card>
        ) : null}

        {/* Current number */}
        <Card>
          <View className="items-center py-2">
            <Text className="font-sans text-sm text-muted-foreground">Net worth</Text>
            <Text
              className="font-sans text-3xl font-bold"
              style={{ color: (latest?.netWorthCents ?? 0) >= 0 ? colors.foreground : colors.danger }}
            >
              {latest ? formatCurrency(latest.netWorthCents) : "—"}
            </Text>
            {delta !== null && delta !== 0 ? (
              <Text
                className="mt-1 font-sans text-sm font-medium"
                style={{ color: delta > 0 ? colors.success : colors.danger }}
              >
                {delta > 0 ? "↑" : "↓"} {formatCurrency(Math.abs(delta), { compact: true })} vs last month
              </Text>
            ) : null}
          </View>
          {accounts.length > 0 ? (
            <View className="mt-2 flex-row justify-around border-t border-border pt-3">
              <View className="items-center">
                <Text className="font-sans text-xs text-muted-foreground">Assets</Text>
                <Text className="font-sans text-sm font-semibold" style={{ color: colors.success }}>
                  {formatCurrency(assetsCents, { compact: true })}
                </Text>
              </View>
              <View className="items-center">
                <Text className="font-sans text-xs text-muted-foreground">Debts</Text>
                <Text className="font-sans text-sm font-semibold" style={{ color: colors.danger }}>
                  {formatCurrency(debtsCents, { compact: true })}
                </Text>
              </View>
            </View>
          ) : null}
        </Card>

        {/* History bars */}
        <Text className="mb-2 mt-5 font-sans text-base font-semibold text-foreground">
          Last {rows.length} months
        </Text>
        {rows.length < 2 ? (
          <Card>
            <EmptyState
              icon="📈"
              title="Your history starts now"
              body="Compound records a net-worth snapshot every month — come back next month to see your first trend."
            />
          </Card>
        ) : (
          <Card>
            <View className="h-[160px] flex-row items-end justify-between gap-1.5">
              {rows.map((r) => {
                const h = Math.max(4, ((r.netWorthCents - minVal) / range) * 140);
                const isLatest = r.month === latest?.month;
                return (
                  <View key={r.month} className="flex-1 items-center">
                    <View
                      className="w-full rounded-t-md"
                      style={{
                        height: h,
                        backgroundColor:
                          r.netWorthCents < 0
                            ? colors.danger
                            : isLatest
                              ? colors.primary
                              : colors.muted,
                      }}
                    />
                    <Text className="mt-1 font-sans text-[9px] text-muted-foreground">
                      {monthLabel(r.month.slice(0, 7)).slice(0, 3)}
                    </Text>
                  </View>
                );
              })}
            </View>
            <View className="mt-3 flex-row justify-between border-t border-border pt-2">
              <Text className="font-sans text-xs text-muted-foreground">
                {monthLabel(rows[0]!.month.slice(0, 7))}: {formatCurrency(rows[0]!.netWorthCents, { compact: true })}
              </Text>
              <Text className="font-sans text-xs text-muted-foreground">
                {latest ? `${monthLabel(latest.month.slice(0, 7))}: ${formatCurrency(latest.netWorthCents, { compact: true })}` : ""}
              </Text>
            </View>
          </Card>
        )}
      </ScrollView>
    </Screen>
  );
}

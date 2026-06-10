import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import * as Haptics from "expo-haptics";
import { calcPercentUsed, getBudgetStatus, formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlaidLink } from "@/hooks/usePlaidLink";
import { messageForError } from "@/lib/errors/messages";
import { queryClient } from "@/lib/queryClient";
import { Screen } from "@/components/layout/Screen";
import {
  Button,
  Card,
  CategoryCard,
  CurrencyDisplay,
  EmptyState,
  ErrorState,
  ProgressArc,
  Skeleton,
  SkeletonRow,
  TransactionRow,
  AccountCard,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const COACH_NUDGE_KEY = "coach_nudge_dismissed_at";
const NUDGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const DASHBOARD_STALE_MS = 5 * 60 * 1000;

const STATUS_COLOR = {
  under: colors.primary,
  warning: colors.warning,
  over: colors.danger,
} as const;

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/** Section-shaped skeletons matching the real layout, not one big block. */
function DashboardSkeleton() {
  return (
    <View className="gap-4 px-4 pb-8">
      <View className="flex-row items-center justify-between py-2">
        <Skeleton width={180} height={24} />
        <Skeleton width={32} height={32} borderRadius={16} />
      </View>
      <Card>
        <View className="items-center gap-3 py-2">
          <Skeleton width={120} height={14} />
          <Skeleton width={160} height={36} />
          <Skeleton width={120} height={120} borderRadius={60} />
          <Skeleton width={140} height={12} />
        </View>
      </Card>
      <View className="flex-row gap-3">
        {[0, 1, 2].map((i) => (
          <Card key={i} style={{ flex: 1 }}>
            <Skeleton width="60%" height={12} />
            <View className="mt-2">
              <Skeleton width="80%" height={18} />
            </View>
          </Card>
        ))}
      </View>
      <View className="flex-row gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} width={140} height={110} borderRadius={16} />
        ))}
      </View>
      <Card style={{ paddingHorizontal: 0 }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <SkeletonRow key={i} />
        ))}
      </Card>
      <Card>
        <Skeleton width={100} height={16} />
        <View className="mt-3">
          <SkeletonRow />
          <SkeletonRow />
        </View>
      </Card>
      <Skeleton width="100%" height={80} borderRadius={16} />
    </View>
  );
}

export default function DashboardScreen() {
  const router = useRouter();
  const toast = useToast();
  const { profile } = useCurrentUser();
  const { openPlaidLink } = usePlaidLink();
  const [nudgeDismissedAt, setNudgeDismissedAt] = useState<number | null>(null);
  const [nudgeLoaded, setNudgeLoaded] = useState(false);
  const lastFetchedAt = useRef(Date.now());

  const dashboard = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.mobile.dashboard,
    staleTime: DASHBOARD_STALE_MS,
  });
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: DASHBOARD_STALE_MS,
  });

  useEffect(() => {
    if (dashboard.dataUpdatedAt) lastFetchedAt.current = dashboard.dataUpdatedAt;
  }, [dashboard.dataUpdatedAt]);

  // Background-refetch when the app foregrounds with stale data.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && Date.now() - lastFetchedAt.current > DASHBOARD_STALE_MS) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    void SecureStore.getItemAsync(COACH_NUDGE_KEY).then((v) => {
      setNudgeDismissedAt(v ? Number(v) : null);
      setNudgeLoaded(true);
    });
  }, []);

  const dismissNudge = useCallback(() => {
    const now = Date.now();
    setNudgeDismissedAt(now);
    void SecureStore.setItemAsync(COACH_NUDGE_KEY, String(now));
  }, []);

  const connectBank = useCallback(() => {
    void openPlaidLink({
      onSuccess: async ({ publicToken, institutionId }) => {
        try {
          await api.plaid.exchange({ publicToken, institutionId });
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
          await queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
        } catch (err) {
          toast.show({ message: messageForError(err), variant: "error" });
        }
      },
      onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    });
  }, [openPlaidLink, toast]);

  if (dashboard.isLoading || categoriesQuery.isLoading) {
    return (
      <Screen>
        <DashboardSkeleton />
      </Screen>
    );
  }
  if (dashboard.isError || !dashboard.data) {
    return (
      <Screen>
        <ErrorState onRetry={() => void dashboard.refetch()} />
      </Screen>
    );
  }

  const d = dashboard.data;
  const categories = categoriesQuery.data?.categories ?? [];
  const catById = new Map(categories.map((c) => [c.id, c]));
  const pctUsed = calcPercentUsed(d.totalSpentCents, d.totalBudgetedCents);
  const arcColor = STATUS_COLOR[getBudgetStatus(d.totalSpentCents, d.totalBudgetedCents)];
  const firstName = profile?.fullName?.split(" ")[0] ?? null;
  const showNudge =
    nudgeLoaded &&
    !d.hasCoach &&
    (nudgeDismissedAt === null || Date.now() - nudgeDismissedAt > NUDGE_COOLDOWN_MS);

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{ paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={dashboard.isRefetching}
            onRefresh={() => void dashboard.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {/* Header */}
        <View className="flex-row items-center justify-between px-4 py-2">
          <Text className="flex-1 font-sans text-xl font-bold text-foreground" numberOfLines={1}>
            {greeting()}
            {firstName ? `, ${firstName}` : ""}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Settings"
            onPress={() => router.push("/(app)/settings")}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="text-2xl">⚙️</Text>
          </Pressable>
        </View>

        {/* Monthly summary */}
        <View className="px-4">
          <Card>
            <View className="items-center py-2">
              <Text className="font-sans text-sm text-muted-foreground">Spent this month</Text>
              <CurrencyDisplay amountCents={d.totalSpentCents} size="display" />
              <View className="mt-3">
                <ProgressArc percent={pctUsed} color={arcColor}>
                  <Text className="font-sans text-lg font-bold text-foreground">
                    {Math.round(pctUsed)}%
                  </Text>
                  <Text className="font-sans text-xs text-muted-foreground">of budget</Text>
                </ProgressArc>
              </View>
              <Text className="mt-3 font-sans text-xs text-muted-foreground">
                {d.daysLeft} {d.daysLeft === 1 ? "day" : "days"} left in {d.monthLabel}
              </Text>
            </View>
          </Card>
        </View>

        {/* Quick stats */}
        <View className="mt-4 flex-row gap-3 px-4">
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">Income</Text>
            <CurrencyDisplay amountCents={d.totalIncomeCents} size="md" style={{ color: colors.success }} />
          </Card>
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">Expenses</Text>
            <CurrencyDisplay amountCents={d.totalSpentCents} size="md" style={{ color: colors.danger }} />
          </Card>
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">Saved</Text>
            <CurrencyDisplay
              amountCents={d.savedCents}
              size="md"
              style={{ color: d.savedCents >= 0 ? colors.success : colors.danger }}
            />
          </Card>
        </View>

        {/* Top categories */}
        <View className="mt-5">
          <Text className="mb-2 px-4 font-sans text-base font-semibold text-foreground">
            Top categories
          </Text>
          {d.topCategories.length === 0 ? (
            <View className="px-4">
              <Card>
                <EmptyState
                  icon="💰"
                  title="Set up your budget"
                  body="Give every category a monthly target and Compound tracks the rest."
                  action={{ label: "Set up your budget", onPress: () => router.push("/(app)/budget") }}
                />
              </Card>
            </View>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 16 }}
            >
              {d.topCategories.map((c) => (
                <CategoryCard
                  key={c.categoryId}
                  variant="compact"
                  category={{
                    categoryId: c.categoryId,
                    name: c.name,
                    icon: c.icon,
                    spentCents: c.spentCents,
                    budgetedCents: c.budgetedCents,
                  }}
                  onPress={() => router.push("/(app)/budget")}
                />
              ))}
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push("/(app)/budget")}
                className="items-center justify-center px-3 active:opacity-70"
                style={{ minWidth: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-sm font-semibold text-primary">See all →</Text>
              </Pressable>
            </ScrollView>
          )}
        </View>

        {/* Recent transactions */}
        <View className="mt-5 px-4">
          <Text className="mb-2 font-sans text-base font-semibold text-foreground">
            Recent transactions
          </Text>
          <Card style={{ paddingHorizontal: 0, paddingVertical: 4 }}>
            {d.recentTransactions.length === 0 ? (
              <EmptyState
                icon="🧾"
                title="No transactions yet"
                body="Connect your bank to see transactions land here automatically."
                action={{ label: "Connect your bank", onPress: connectBank }}
              />
            ) : (
              <>
                {d.recentTransactions.map((t) => (
                  <TransactionRow
                    key={t.id}
                    transaction={t}
                    categoryName={t.categoryId ? (catById.get(t.categoryId)?.name ?? null) : null}
                    categoryIcon={t.categoryId ? (catById.get(t.categoryId)?.icon ?? null) : null}
                    onPress={() => router.push(`/(app)/transactions/${t.id}`)}
                  />
                ))}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push("/(app)/transactions")}
                  className="items-center justify-center py-3 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-sm font-semibold text-primary">See all →</Text>
                </Pressable>
              </>
            )}
          </Card>
        </View>

        {/* Accounts */}
        <View className="mt-5 px-4">
          <Text className="mb-2 font-sans text-base font-semibold text-foreground">Accounts</Text>
          {d.accounts.length === 0 ? (
            <Card>
              <Text className="mb-3 font-sans text-sm text-muted-foreground">
                Connect your bank to pull balances and transactions automatically.
              </Text>
              <Button onPress={connectBank}>Connect your bank</Button>
            </Card>
          ) : (
            d.accounts.map((a) => (
              <Pressable
                key={a.id}
                accessibilityRole="button"
                onPress={() =>
                  a.health === "reauth"
                    ? router.push({ pathname: "/(app)/accounts", params: { highlight: a.id } })
                    : router.push("/(app)/accounts")
                }
              >
                <AccountCard account={a} />
              </Pressable>
            ))
          )}
        </View>

        {/* Coach nudge */}
        {showNudge ? (
          <View className="mt-5 px-4">
            <Card style={{ backgroundColor: colors.muted }}>
              <View className="flex-row items-start justify-between">
                <Text className="flex-1 pr-2 font-sans text-base font-semibold text-foreground">
                  Get more from Compound — work with a financial coach
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Dismiss"
                  onPress={dismissNudge}
                  className="items-center justify-center active:opacity-70"
                  style={{
                    minHeight: MIN_TOUCH_TARGET,
                    minWidth: MIN_TOUCH_TARGET,
                    marginTop: -8,
                    marginRight: -8,
                  }}
                >
                  <Text className="font-sans text-lg text-muted-foreground">✕</Text>
                </Pressable>
              </View>
              <Text className="mt-1 font-sans text-sm text-muted-foreground">
                A coach sees your numbers (view-only) and helps you hit your goals faster.
              </Text>
              <View className="mt-3 self-start">
                <Button size="sm" onPress={() => router.push("/(app)/coach")}>
                  Find a coach
                </Button>
              </View>
            </Card>
          </View>
        ) : null}

        <Text className="mt-6 px-4 text-center font-sans text-xs text-muted-foreground">
          {formatCurrency(d.totalBudgetedCents, { compact: true })} budgeted for {d.monthLabel}
        </Text>
      </ScrollView>
    </Screen>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import * as Haptics from "expo-haptics";
import { calcPercentUsed, getBudgetStatus, formatCurrency, computeNetWorthFromAccounts } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { usePlaidLink } from "@/hooks/usePlaidLink";
import { messageForError } from "@/lib/errors/messages";
import { queryClient } from "@/lib/queryClient";
import { Screen } from "@/components/layout/Screen";
import { DashboardSkeleton } from "@/components/skeletons";
import { WeeklyPulse } from "@/components/WeeklyPulse";
import { OutstandingInvoiceBanner } from "@/components/OutstandingInvoiceBanner";
import { CoachTasksCard } from "@/components/CoachTasksCard";
import { HomeworkCard } from "@/components/HomeworkCard";
import { HealthScoreCard } from "@/components/HealthScoreCard";
import { GettingStartedChecklist } from "@/components/GettingStartedChecklist";
import { RoundupCard } from "@/components/RoundupCard";
import { MethodSection } from "@/components/method-dashboard";
import {
  Button,
  Card,
  CategoryCard,
  CurrencyDisplay,
  EmptyState,
  ErrorState,
  InsightCard,
  ProgressArc,
  TransactionRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const COACH_NUDGE_KEY = "coach_nudge_dismissed_at";
const NUDGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const DASHBOARD_STALE_MS = 5 * 60 * 1000;

/** Account types whose balance counts against net worth. */

// Record this month's net-worth snapshot at most once per app launch PER
// USER (the server upserts per month, so duplicates are harmless — this just
// avoids a write on every dashboard render while still covering a sign-out/
// sign-in to a different account within one launch).
let snapshotRecordedForUser: string | null = null;

// Existing-user migration guard (mobile mirror of the web /app → /app/
// welcome-back redirect): a consumer with NO budget method gets routed to
// the one-time interstitial — once per user per launch; afterwards the
// dashboard shows the choose-method card instead (never a redirect loop).
let welcomeBackShownForUser: string | null = null;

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

export default function DashboardScreen() {
  const router = useRouter();
  const toast = useToast();
  const { user, profile, unreadCount } = useCurrentUser();
  const budgetMethod = useBudgetMethod();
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
  const insightsQuery = useQuery({
    queryKey: queryKeys.spendingInsights,
    queryFn: api.insights.spending,
    staleTime: 30 * 60 * 1000,
  });
  const netWorthQuery = useQuery({
    queryKey: queryKeys.netWorth,
    queryFn: () => api.netWorth.snapshots(),
    staleTime: 30 * 60 * 1000,
  });

  useEffect(() => {
    if (dashboard.dataUpdatedAt) lastFetchedAt.current = dashboard.dataUpdatedAt;
  }, [dashboard.dataUpdatedAt]);

  // Live net worth from the dashboard's account balances, via the canonical
  // reducer shared with web (assets = depository/investment + property/vehicle;
  // a `type='other'` non-property account counts toward neither side). The
  // snapshot write below is server-authoritative — the server recomputes and
  // ignores these posted values — so this is for the on-screen tile only.
  const accounts = dashboard.data?.accounts ?? [];
  const { assetsCents, debtsCents, netWorthCents } = computeNetWorthFromAccounts(
    accounts.map((a) => ({ type: a.type, subtype: a.subtype, balanceCents: a.currentBalanceCents })),
  );

  useEffect(() => {
    if (!dashboard.data || dashboard.data.accounts.length === 0) return;
    const userId = user?.id ?? "unknown";
    if (snapshotRecordedForUser === userId) return;
    snapshotRecordedForUser = userId;
    api.netWorth
      .recordSnapshot({ netWorthCents, assetsCents, debtsCents })
      .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.netWorth }))
      .catch(() => {
        // Best-effort — a failed snapshot only delays the trend baseline.
      });
    // Intentionally keyed on data presence only — one write per launch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboard.data]);

  // Existing-user migration: no budget method at all → the one-time
  // welcome-back interstitial (web parity). Once per user per launch;
  // partners never see it (they follow the owner's budget).
  useEffect(() => {
    if (budgetMethod.isLoading || budgetMethod.isError) return;
    if (budgetMethod.method !== null || budgetMethod.isSharedBudget) return;
    if (!profile || profile.onboardingCompletedAt === null) return; // new users go through onboarding
    const userId = user?.id ?? "unknown";
    if (welcomeBackShownForUser === userId) return;
    welcomeBackShownForUser = userId;
    router.push("/onboarding/welcome-back");
  }, [budgetMethod.isLoading, budgetMethod.isError, budgetMethod.method, budgetMethod.isSharedBudget, profile, user?.id, router]);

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
  if (!dashboard.data) {
    return (
      <Screen>
        <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />
      </Screen>
    );
  }

  const d = dashboard.data;
  const categories = categoriesQuery.data?.categories ?? [];
  const catById = new Map(categories.map((c) => [c.id, c]));
  // PYF substitution (web parity): the method has no envelope budgets, so
  // "% of budget" would divide by zero-ish. Grade spend against the method's
  // available-to-spend instead (available = safeToSpend + spent when the
  // server flagged the substitution).
  const pyfArc =
    d.safeToSpendSource === "pay_yourself_first" && typeof d.safeToSpendCents === "number";
  const arcDenomCents = pyfArc
    ? d.safeToSpendCents! + d.totalSpentCents
    : d.totalBudgetedCents;
  const pctUsed = calcPercentUsed(d.totalSpentCents, arcDenomCents);
  const arcColor = STATUS_COLOR[getBudgetStatus(d.totalSpentCents, arcDenomCents)];
  const firstName = profile?.fullName?.split(" ")[0] ?? null;
  // Methods with their own dashboard section replace the envelope-style
  // "Top categories" block (web parity: the three-bucket method IS the
  // standard envelope view; the other methods render their section instead).
  const hasMethodSection =
    budgetMethod.isSetupComplete &&
    budgetMethod.method !== null &&
    budgetMethod.method !== "plan_ahead";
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
            onRefresh={() => {
              void dashboard.refetch();
              void insightsQuery.refetch();
              void netWorthQuery.refetch();
              // Outstanding-invoice banner (fail-quiet, may be idle) — refresh
              // so a coach's mark-paid clears it on an explicit pull.
              void queryClient.invalidateQueries({ queryKey: queryKeys.myInvoices });
            }}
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
            accessibilityLabel={
              unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"
            }
            onPress={() => router.push("/(app)/notifications")}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="text-2xl">🔔</Text>
            {unreadCount > 0 ? (
              <View
                className="absolute right-1 top-1 items-center justify-center rounded-full px-1"
                style={{ minWidth: 16, height: 16, backgroundColor: colors.danger }}
              >
                <Text className="font-sans text-[10px] font-bold text-white">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </Text>
              </View>
            ) : null}
          </Pressable>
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

        {/* Post-onboarding setup checklist — hides itself once dismissed,
            all done, or once the essentials (bank/budget/goal) are done. */}
        <GettingStartedChecklist />

        {/* Serving cached data while the refetch fails (offline / server
            blip) — say how old it is rather than replacing data with an
            error screen. Pull-to-refresh retries. */}
        {dashboard.isError ? (
          <View
            className="mx-4 mb-2 rounded-xl px-3 py-2"
            style={{ backgroundColor: colors.warningSurface }}
          >
            <Text className="font-sans text-xs" style={{ color: colors.warning }}>
              Showing saved data — last updated{" "}
              {new Date(dashboard.dataUpdatedAt).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
              . Pull to refresh.
            </Text>
          </View>
        ) : null}

        {/* Unpaid coach invoice(s) — top-of-dashboard, not dismissible
            (web parity: components/app/OutstandingInvoiceBanner.tsx). */}
        <OutstandingInvoiceBanner />

        {/* Household partner view (Gap 2): following the owner's budget. */}
        {budgetMethod.isSharedBudget ? (
          <View className="mx-4 mb-2 rounded-2xl px-4 py-2.5" style={{ backgroundColor: colors.muted }}>
            <Text className="font-sans text-xs text-muted-foreground">
              👥 Viewing{" "}
              {budgetMethod.sharedBudgetOwnerName
                ? `${budgetMethod.sharedBudgetOwnerName}'s`
                : "your partner's"}{" "}
              budget — you share one plan
            </Text>
          </View>
        ) : null}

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
                  <Text className="font-sans text-xs text-muted-foreground">
                    {pyfArc ? "of available" : "of budget"}
                  </Text>
                </ProgressArc>
              </View>
              <Text className="mt-3 font-sans text-xs text-muted-foreground">
                {d.daysLeft} {d.daysLeft === 1 ? "day" : "days"} left in {d.monthLabel}
              </Text>
            </View>
          </Card>
        </View>

        {/* Safe to spend — mirror of the web hero's anchor metric: income −
            spend − upcoming bills − goal earmarks. Hidden entirely when the
            server predates the field (deploy ordering). */}
        {typeof d.safeToSpendCents === "number" && typeof d.safePerDayCents === "number" ? (
        <View className="mt-4 px-4">
          <Card style={{ backgroundColor: colors.muted }}>
            {d.totalIncomeCents > 0 || d.safeToSpendSource === "pay_yourself_first" ? (
              <>
                <Text
                  className="font-sans text-xs font-bold uppercase tracking-widest"
                  style={{ color: d.safeToSpendCents >= 0 ? colors.success : colors.danger }}
                >
                  {d.safeToSpendSource === "pay_yourself_first"
                    ? d.safeToSpendCents >= 0 ? "Available to spend" : "Past your available"
                    : d.safeToSpendCents >= 0 ? "Safe to spend" : "Over your plan"}
                </Text>
                <CurrencyDisplay
                  amountCents={Math.abs(d.safeToSpendCents)}
                  size="lg"
                  style={d.safeToSpendCents < 0 ? { color: colors.danger } : undefined}
                />
                <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                  {d.safeToSpendCents >= 0
                    ? d.safeToSpendSource === "pay_yourself_first"
                      ? `≈ ${formatCurrency(Math.max(0, d.safePerDayCents), { compact: true })}/day · ${d.daysLeft} ${d.daysLeft === 1 ? "day" : "days"} left — savings came out first`
                      : `≈ ${formatCurrency(Math.max(0, d.safePerDayCents), { compact: true })}/day · ${d.daysLeft} ${d.daysLeft === 1 ? "day" : "days"} left after upcoming bills and goals`
                    : d.safeToSpendSource === "pay_yourself_first"
                      ? `Spent past ${d.monthLabel}'s available amount`
                      : `Committed more than ${d.monthLabel}'s income`}
                </Text>
              </>
            ) : (
              <>
                <Text className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
                  Safe to spend
                </Text>
                <Text className="font-sans text-xl font-bold text-muted-foreground">—</Text>
                <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                  No income detected this month yet
                </Text>
              </>
            )}
          </Card>
        </View>
        ) : null}

        {/* Quick stats (2×2: income / expenses / saved / net worth) */}
        <View className="mt-4 gap-3 px-4">
          <View className="flex-row gap-3">
            <Card style={{ flex: 1 }}>
              <Text className="font-sans text-xs text-muted-foreground">Income</Text>
              <CurrencyDisplay amountCents={d.totalIncomeCents} size="md" style={{ color: colors.success }} />
            </Card>
            <Card style={{ flex: 1 }}>
              <Text className="font-sans text-xs text-muted-foreground">Expenses</Text>
              <CurrencyDisplay amountCents={d.totalSpentCents} size="md" style={{ color: colors.danger }} />
            </Card>
          </View>
          <View className="flex-row gap-3">
            <Card style={{ flex: 1 }}>
              <Text className="font-sans text-xs text-muted-foreground">Saved</Text>
              <CurrencyDisplay
                amountCents={d.savedCents}
                size="md"
                style={{ color: d.savedCents >= 0 ? colors.success : colors.danger }}
              />
            </Card>
            <Card style={{ flex: 1 }} onPress={() => router.push("/(app)/net-worth")}>
              <Text className="font-sans text-xs text-muted-foreground">Net worth →</Text>
              <CurrencyDisplay
                amountCents={netWorthCents}
                size="md"
                style={{ color: netWorthCents >= 0 ? colors.foreground : colors.danger }}
              />
              {(() => {
                const prev = netWorthQuery.data?.previous?.netWorthCents;
                if (prev === undefined || prev === null) return null;
                const delta = netWorthCents - prev;
                if (delta === 0) return null;
                return (
                  <Text
                    className="mt-0.5 font-sans text-xs font-medium"
                    style={{ color: delta > 0 ? colors.success : colors.danger }}
                  >
                    {delta > 0 ? "↑" : "↓"} {formatCurrency(Math.abs(delta), { compact: true })} this month
                  </Text>
                );
              })()}
            </Card>
          </View>
        </View>

        {/* Health score preview — taps through to the full Progress screen. */}
        <View className="mt-4">
          <HealthScoreCard />
        </View>

        {/* Quick links to the secondary money screens */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8, alignItems: "center" }}
          style={{ flexGrow: 0, height: MIN_TOUCH_TARGET }}
          className="mt-4"
        >
          {(
            [
              { icon: "✨", label: "Ask", href: "/(app)/ask" },
              { icon: "🎯", label: "Goals", href: "/(app)/goals" },
              { icon: "💳", label: "Debts", href: "/(app)/debts" },
              { icon: "📅", label: "Bills", href: "/(app)/bills" },
              { icon: "🔮", label: "Forecast", href: "/(app)/forecast" },
              { icon: "📊", label: "Reports", href: "/(app)/reports" },
              { icon: "📈", label: "Analytics", href: "/(app)/analytics" },
              { icon: "🔁", label: "Subscriptions", href: "/(app)/subscriptions" },
              { icon: "💹", label: "Net Worth", href: "/(app)/net-worth" },
            ] as const
          ).map((l) => (
            <Pressable
              key={l.label}
              accessibilityRole="button"
              onPress={() => router.push(l.href)}
              className="flex-row items-center gap-1.5 rounded-full border px-4 active:opacity-70"
              style={{
                minHeight: MIN_TOUCH_TARGET - 6,
                borderColor: colors.border,
                backgroundColor: colors.surface,
              }}
            >
              <Text>{l.icon}</Text>
              <Text className="font-sans text-sm font-medium text-foreground">{l.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {/* Method-aware budget section (zero-based / 50-30-20 / custom; also
            the setup-in-progress + choose-method cards). */}
        <MethodSection />

        {/* Top categories — the envelope view; replaced by the method
            section for methods that have their own. */}
        {hasMethodSection ? null : (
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
                    color: c.color,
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
        )}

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
                    categoryColor={t.categoryId ? (catById.get(t.categoryId)?.color ?? null) : null}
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

        {/* Weekly AI insight + win (server-cached weekly; dismiss syncs to web) */}
        <WeeklyPulse />

        {/* "Round up this week" nudge — renders nothing once applied for the
            week or when there's nothing to round up / no goal to apply it to. */}
        <RoundupCard />

        {/* Coach-assigned action items + goal proposals (renders nothing without a coach) */}
        <CoachTasksCard />

        {/* Coach-assigned homework (renders nothing without open assignments) */}
        <HomeworkCard />

        {/* Spending insights — only when the server found something to say */}
        {(insightsQuery.data?.insights.length ?? 0) > 0 ? (
          <View className="mt-5">
            <Text className="mb-2 px-4 font-sans text-base font-semibold text-foreground">
              Insights
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 16 }}
            >
              {insightsQuery.data?.insights.map((ins) => (
                <InsightCard key={ins.id} insight={ins} />
              ))}
            </ScrollView>
          </View>
        ) : null}

        {/* Accounts live on their own tab — the dashboard only surfaces a
            connection problem that needs fixing (reauth), not the full list. */}
        {d.accounts.some((a) => a.health === "reauth") ? (
          <View className="mt-5 px-4">
            <Card
              style={{ borderWidth: 1, borderColor: colors.danger }}
              onPress={() =>
                router.push({
                  pathname: "/(app)/accounts",
                  params: { highlight: d.accounts.find((a) => a.health === "reauth")?.id ?? "" },
                })
              }
            >
              <Text className="font-sans text-base font-semibold" style={{ color: colors.danger }}>
                A bank needs to be reconnected
              </Text>
              <Text className="mt-1 font-sans text-sm text-muted-foreground">
                New transactions and balances won&apos;t sync until you reconnect. Tap to fix it.
              </Text>
            </Card>
          </View>
        ) : null}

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
          {pyfArc
            ? `${formatCurrency(arcDenomCents, { compact: true })} available after savings for ${d.monthLabel}`
            : `${formatCurrency(d.totalBudgetedCents, { compact: true })} budgeted for ${d.monthLabel}`}
        </Text>
      </ScrollView>
    </Screen>
  );
}

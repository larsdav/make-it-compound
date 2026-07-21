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
import { TabHeader } from "@/components/layout/TabHeader";
import { DashboardSkeleton } from "@/components/skeletons";
import { WeeklyPulse, useWeeklyPulseVisible } from "@/components/WeeklyPulse";
import { OutstandingInvoiceBanner } from "@/components/OutstandingInvoiceBanner";
import { CoachTasksCard, useCoachTasksVisible } from "@/components/CoachTasksCard";
import { HomeworkCard, useHomeworkVisible } from "@/components/HomeworkCard";
import { HealthScoreCard } from "@/components/HealthScoreCard";
import { GettingStartedChecklist } from "@/components/GettingStartedChecklist";
import { RoundupCard, useRoundupVisible } from "@/components/RoundupCard";
import { MethodSection } from "@/components/method-dashboard";
import {
  Button,
  Card,
  CategoryCard,
  CurrencyDisplay,
  DismissButton,
  EmptyState,
  ErrorState,
  InsightCard,
  ProgressArc,
  SectionLabel,
  TransactionRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const COACH_NUDGE_KEY = "coach_nudge_dismissed_at";
const NUDGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const DASHBOARD_STALE_MS = 5 * 60 * 1000;
/** Fixed width for each "For you" carousel slide (RoundupCard/CoachTasksCard/
 *  HomeworkCard/WeeklyPulse — none of which define their own width, since
 *  they're normally block-level). InsightCard manages its own 260px width
 *  already, so it isn't wrapped. */
const FOR_YOU_CARD_WIDTH = 300;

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

  // ── "For you" carousel visibility ────────────────────────────────────────
  // Each hook mirrors the exact queryKey/queryFn/staleTime the corresponding
  // card component uses internally, so TanStack Query dedupes them into the
  // SAME cached request (no extra network calls) — we only read the cache
  // here to decide whether a slide is worth allocating, so the carousel
  // never shows a blank slide for a card that's about to render null.
  // useRoundupVisible additionally folds in RoundupCard's SecureStore
  // per-week dismissal flag, which a bare query can't see.
  const hasWeeklyPulse = useWeeklyPulseVisible();
  const hasRoundup = useRoundupVisible();
  const hasCoachTasks = useCoachTasksVisible();
  const hasHomework = useHomeworkVisible();
  const hasSpendingInsights = (insightsQuery.data?.insights.length ?? 0) > 0;
  const hasForYouContent = hasWeeklyPulse || hasRoundup || hasCoachTasks || hasHomework || hasSpendingInsights;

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

  const hasSafeToSpend = typeof d.safeToSpendCents === "number" && typeof d.safePerDayCents === "number";
  const hasIncome = d.totalIncomeCents > 0 || d.safeToSpendSource === "pay_yourself_first";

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
        <TabHeader
          title={`${greeting()}${firstName ? `, ${firstName}` : ""}`}
          right={
            <>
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
            </>
          }
        />

        {/* Hero — safe-to-spend is the headline; the month-progress arc is a
            secondary element inside the SAME card (previously two competing
            hero cards). */}
        <View className="px-4">
          <Card>
            <View className="flex-row items-center">
              <View className="flex-1 pr-3">
                {hasSafeToSpend ? (
                  hasIncome ? (
                    <>
                      <Text
                        className="font-sans text-xs font-bold uppercase tracking-widest"
                        style={{ color: d.safeToSpendCents! >= 0 ? colors.success : colors.danger }}
                      >
                        {d.safeToSpendSource === "pay_yourself_first"
                          ? d.safeToSpendCents! >= 0 ? "Available to spend" : "Past your available"
                          : d.safeToSpendCents! >= 0 ? "Safe to spend" : "Over your plan"}
                      </Text>
                      <CurrencyDisplay
                        amountCents={Math.abs(d.safeToSpendCents!)}
                        size="display"
                        style={d.safeToSpendCents! < 0 ? { color: colors.danger } : undefined}
                      />
                      <Text className="mt-1 font-sans text-xs text-muted-foreground">
                        {d.safeToSpendCents! >= 0
                          ? d.safeToSpendSource === "pay_yourself_first"
                            ? `≈ ${formatCurrency(Math.max(0, d.safePerDayCents!), { compact: true })}/day · ${d.daysLeft} ${d.daysLeft === 1 ? "day" : "days"} left — savings came out first`
                            : `≈ ${formatCurrency(Math.max(0, d.safePerDayCents!), { compact: true })}/day · ${d.daysLeft} ${d.daysLeft === 1 ? "day" : "days"} left after upcoming bills and goals`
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
                      <Text className="font-sans text-2xl font-bold text-muted-foreground">—</Text>
                      <Text className="mt-1 font-sans text-xs text-muted-foreground">
                        No income detected this month yet
                      </Text>
                    </>
                  )
                ) : (
                  <>
                    <Text className="font-sans text-sm text-muted-foreground">Spent this month</Text>
                    <CurrencyDisplay amountCents={d.totalSpentCents} size="display" />
                  </>
                )}
              </View>
              <ProgressArc percent={pctUsed} color={arcColor} size={80} strokeWidth={8}>
                <Text className="font-sans text-base font-bold text-foreground">
                  {Math.round(pctUsed)}%
                </Text>
                {/* The number is percent USED (calcPercentUsed), so the label
                    must say "spent" — labeling it "available" read as "72%
                    available" when 72% was gone (2026-07-13 report). The
                    caption below names the denominator (available/budgeted). */}
                <Text className="font-sans text-[10px] text-muted-foreground">
                  spent
                </Text>
              </ProgressArc>
            </View>
            {/* The arc communicates a %, not a dollar amount — this caption
                keeps the actual spend visible even when safe-to-spend is the
                headline (previously only shown in the no-safe-to-spend
                fallback branch above). */}
            {hasSafeToSpend ? (
              <Text className="mt-3 font-sans text-xs text-muted-foreground">
                {formatCurrency(d.totalSpentCents, { compact: true })} spent ·{" "}
                {formatCurrency(arcDenomCents, { compact: true })} {pyfArc ? "available" : "budgeted"} this
                month
              </Text>
            ) : null}
            <Text
              className={`font-sans text-xs text-muted-foreground ${hasSafeToSpend ? "mt-1" : "mt-3"}`}
            >
              {d.daysLeft} {d.daysLeft === 1 ? "day" : "days"} left in {d.monthLabel}
            </Text>
          </Card>
        </View>

        {/* Quick links to the secondary money screens — directly below the
            hero, ahead of the checklist/banners/stats. */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8, alignItems: "center" }}
          style={{ flexGrow: 0, height: MIN_TOUCH_TARGET }}
          className="mt-5"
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

        {/* Post-onboarding setup checklist — hides itself once dismissed,
            all done, or once the essentials (bank/budget/goal) are done. */}
        <GettingStartedChecklist />

        {/* Serving cached data while the refetch fails (offline / server
            blip) — say how old it is rather than replacing data with an
            error screen. Pull-to-refresh retries. */}
        {dashboard.isError ? (
          <View
            className="mt-5 mx-4 rounded-xl px-3 py-2"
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
          <View className="mt-5 mx-4 rounded-2xl px-4 py-2.5" style={{ backgroundColor: colors.muted }}>
            <Text className="font-sans text-xs text-muted-foreground">
              👥 Viewing{" "}
              {budgetMethod.sharedBudgetOwnerName
                ? `${budgetMethod.sharedBudgetOwnerName}'s`
                : "your partner's"}{" "}
              budget — you share one plan
            </Text>
          </View>
        ) : null}

        {/* Quick stats (Income / Saved / Net worth — "Expenses" dropped, it
            repeated the hero's spend number). */}
        <View className="mt-5 flex-row gap-3 px-4">
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">Income</Text>
            <CurrencyDisplay amountCents={d.totalIncomeCents} size="md" style={{ color: colors.success }} />
          </Card>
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

        {/* Health score preview — taps through to the full Progress screen. */}
        <View className="mt-5">
          <HealthScoreCard />
        </View>

        {/* Method-aware budget section (zero-based / 50-30-20 / custom; also
            the setup-in-progress + choose-method cards). */}
        <MethodSection />

        {/* Top categories — the envelope view; replaced by the method
            section for methods that have their own. */}
        {hasMethodSection ? null : (
        <View className="mt-5">
          <SectionLabel topClassName="mt-0">Top categories</SectionLabel>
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

        {/* Online vs. in-store split (Plaid payment_channel, migration 0140).
            Omitted by the server entirely when there's no channel data yet
            (manual-only accounts, pre-migration syncs) — mirrors the web
            dashboard's placement near top spending. */}
        {d.channelBreakdown && (
          <View className="mt-5 px-4">
            <Card>
              <View className="flex-row items-center justify-between">
                <Text className="font-sans text-xs text-muted-foreground">Online vs. in-store</Text>
                <Text className="font-sans text-xs font-medium text-foreground">
                  {formatCurrency(d.channelBreakdown.onlineCents, { compact: true })} online ·{" "}
                  {formatCurrency(d.channelBreakdown.inStoreCents, { compact: true })} in-store
                </Text>
              </View>
            </Card>
          </View>
        )}

        {/* Recent transactions */}
        <View className="mt-5">
          <SectionLabel topClassName="mt-0">Recent transactions</SectionLabel>
          <View className="px-4">
          <Card style={{ paddingHorizontal: 0, paddingVertical: 4 }}>
            {d.recentTransactions.length === 0 ? (
              <EmptyState
                icon="🧾"
                title="No transactions here"
                body="Connect a bank and they'll flow in automatically — usually within a minute."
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
        </View>

        {/* "For you" — WeeklyPulse, RoundupCard, CoachTasksCard, HomeworkCard,
            and spending insights used to be five separate stacked sections;
            now they share one horizontally-scrolling slot. Each card keeps
            its own internal logic/dismissal; the visibility flags above just
            decide whether a slide is worth allocating. */}
        {hasForYouContent ? (
          <View className="mt-5">
            <SectionLabel topClassName="mt-0">For you</SectionLabel>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 16, gap: 12 }}
            >
              {hasWeeklyPulse ? (
                <View style={{ width: FOR_YOU_CARD_WIDTH }}>
                  <WeeklyPulse />
                </View>
              ) : null}
              {hasRoundup ? (
                <View style={{ width: FOR_YOU_CARD_WIDTH }}>
                  <RoundupCard />
                </View>
              ) : null}
              {hasCoachTasks ? (
                <View style={{ width: FOR_YOU_CARD_WIDTH }}>
                  <CoachTasksCard />
                </View>
              ) : null}
              {hasHomework ? (
                <View style={{ width: FOR_YOU_CARD_WIDTH }}>
                  <HomeworkCard />
                </View>
              ) : null}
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
                <DismissButton onPress={dismissNudge} accessibilityLabel="Dismiss coach nudge" />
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
      </ScrollView>
    </Screen>
  );
}

/**
 * Dashboard — production layout. Boot data drives identity + plan;
 * derived widgets compute from accounts / goals / transactions.
 *
 * Widgets, top → bottom:
 *   1. Greeting + unread notifications hint
 *   2. Net worth hero (tinted) with an assets / debts split
 *   3. Top goal progress (cycle to next on tap → /goals)
 *   4. Recent activity (last 5 transactions, with merchant avatars)
 *   5. Plan / trial countdown
 */

import { useCallback, useMemo, useState } from "react";
import {
  Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ProgressBar } from "@/components/ProgressBar";
import { MerchantAvatar } from "@/components/MerchantAvatar";
import { WealthBuildingCard } from "@/components/WealthBuildingCard";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard, SkeletonBlock } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius } from "@/theme/tokens";
import {
  boot, listAccounts, listGoals, listTransactions, upsertNetWorthSnapshot, getWealthBuilding,
  getNetWorthMilestone, dismissNetWorthMilestone,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { BootResponse } from "@/api/types";
import { formatCurrency, formatDate } from "@/util/format";

export default function DashboardScreen() {
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);

  const bootQ = useQuery({ queryKey: qk.boot, queryFn: boot });

  const [accountsQ, goalsQ, txQ] = useQueries({
    queries: [
      { queryKey: qk.accounts.all, queryFn: () => listAccounts().then((r) => r.accounts) },
      { queryKey: qk.goals,        queryFn: () => listGoals().then((r) => r.goals) },
      { queryKey: qk.transactions.list({}), queryFn: () => listTransactions({ limit: 5 }) },
    ],
  });

  // Wealth-building rollup (saving + investing transfers this month). Display-only;
  // the card hides itself when nothing was set aside, matching the web dashboard.
  const wealthQ = useQuery({ queryKey: qk.wealthBuilding, queryFn: () => getWealthBuilding(1) });

  // Net-worth milestone (round-number ladder + all-time high). Mirrors the web
  // dashboard banner; the server derives it from net_worth_snapshots and tracks
  // dismissal per-milestone in KV. Locally hide on dismiss for instant feedback.
  const milestoneQ = useQuery({ queryKey: qk.netWorthMilestone, queryFn: getNetWorthMilestone });
  const [milestoneDismissed, setMilestoneDismissed] = useState(false);
  const milestone = milestoneQ.data?.milestone ?? null;
  const showMilestone = !!milestone && !milestoneQ.data?.dismissed && !milestoneDismissed;
  const onDismissMilestone = useCallback(() => {
    if (!milestone) return;
    setMilestoneDismissed(true);
    dismissNetWorthMilestone(milestone.key).catch(() => {});
  }, [milestone]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([
      bootQ.refetch(), accountsQ.refetch(), goalsQ.refetch(), txQ.refetch(), wealthQ.refetch(),
      milestoneQ.refetch(),
    ]);
    setRefreshing(false);
  }, [bootQ, accountsQ, goalsQ, txQ, wealthQ, milestoneQ]);

  // Derived: net worth (assets − liabilities). Credit balances are
  // stored as negative current_balance_cents, so a simple sum works.
  const { netCents, assetsCents, debtsCents } = useMemo(() => {
    if (!accountsQ.data) return { netCents: null as number | null, assetsCents: 0, debtsCents: 0 };
    const assets = accountsQ.data.filter((a) => a.currentBalanceCents > 0).reduce((s, a) => s + a.currentBalanceCents, 0);
    const debts  = accountsQ.data.filter((a) => a.currentBalanceCents < 0).reduce((s, a) => s + Math.abs(a.currentBalanceCents), 0);
    return { netCents: assets - debts, assetsCents: assets, debtsCents: debts };
  }, [accountsQ.data]);

  // Fire-and-forget snapshot on first net-worth read each session so
  // long-range trend data accrues even when the user doesn't visit web.
  useMemo(() => {
    if (netCents == null) return;
    upsertNetWorthSnapshot({
      netWorthCents: netCents,
      assetsCents,
      debtsCents,
    }).catch(() => {});
  }, [netCents, assetsCents, debtsCents]);

  // Top goal: pick the one closest to completion but not yet done.
  const topGoal = useMemo(() => {
    if (!goalsQ.data) return null;
    const candidates = goalsQ.data.filter((g) => g.status !== "completed" && g.targetAmount > 0);
    if (candidates.length === 0) return null;
    return candidates
      .slice()
      .sort((a, b) => b.percentComplete - a.percentComplete)[0]!;
  }, [goalsQ.data]);

  if (bootQ.isError) {
    return (
      <ScreenContainer>
        <View style={styles.errorWrap}>
          <ErrorView message={bootQ.error?.message ?? "Couldn't load your dashboard."} onRetry={() => bootQ.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const greeting  = greet(bootQ.data?.profile?.fullName);
  const unread    = bootQ.data?.unreadCount ?? 0;
  const acctCount = accountsQ.data?.length ?? 0;

  return (
    <ScreenContainer>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand.green} />
        }
      >
        <View>
          <Text style={styles.eyebrow}>{todayLabel()}</Text>
          {bootQ.isLoading && !bootQ.data ? (
            <SkeletonBlock width="60%" height={30} />
          ) : (
            <Text style={styles.greeting}>{greeting}</Text>
          )}
          {unread > 0 ? (
            <Pressable
              onPress={() => router.push("/(app)/notifications")}
              style={({ pressed }) => [styles.unreadHint, pressed && { opacity: 0.7 }]}
              testID="dashboard-unread"
              accessibilityRole="button"
              accessibilityLabel={`${unread} new ${unread === 1 ? "notification" : "notifications"}. Tap to view.`}
            >
              <Ionicons name="notifications" size={14} color={colors.brand.green} />
              <Text style={styles.unreadText}>
                {unread} {unread === 1 ? "new notification" : "new notifications"}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Net worth hero */}
        {accountsQ.isLoading ? (
          <SkeletonCard lines={2} />
        ) : acctCount > 0 ? (
          <Pressable
            onPress={() => router.push("/(app)/accounts")}
            style={({ pressed }) => pressed && { opacity: 0.9 }}
            testID="dashboard-networth"
            accessibilityRole="button"
            accessibilityLabel={`Net worth ${formatCurrency(netCents ?? 0)} across ${acctCount} ${acctCount === 1 ? "account" : "accounts"}. Tap to view accounts.`}
          >
            <Card variant="tint" style={styles.hero}>
              <View style={styles.heroTopRow}>
                <Text style={[styles.eyebrow, { color: colors.text.secondary, marginBottom: 0 }]}>Net worth</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.text.muted} />
              </View>
              <Text
                style={[styles.heroValue, (netCents ?? 0) < 0 && { color: colors.state.error }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
              >
                {formatCurrency(netCents ?? 0)}
              </Text>
              <Text style={styles.heroSub}>
                Across {acctCount} {acctCount === 1 ? "account" : "accounts"}
              </Text>
              <View style={styles.heroSplit}>
                <View style={styles.heroSplitCol}>
                  <Text style={styles.miniLabel}>Assets</Text>
                  <Text style={styles.miniValue}>{formatCurrency(assetsCents)}</Text>
                </View>
                <View style={[styles.heroSplitCol, styles.heroSplitDivider]}>
                  <Text style={styles.miniLabel}>Debts</Text>
                  <Text style={[styles.miniValue, debtsCents > 0 && { color: colors.state.error }]}>
                    {formatCurrency(debtsCents)}
                  </Text>
                </View>
              </View>
            </Card>
          </Pressable>
        ) : (
          <Card variant="tint" style={styles.hero}>
            <View style={styles.emptyHeroIcon}>
              <Ionicons name="link" size={22} color={colors.brand.green} />
            </View>
            <Text style={[typography.h2, { color: colors.brand.green }]}>Connect your first account</Text>
            <Text style={[typography.body, { color: colors.text.secondary, marginTop: 6 }]}>
              Plaid keeps your transactions in sync. Open Accounts to get started.
            </Text>
          </Card>
        )}

        {/* Net-worth milestone celebration (auto-hides when none / dismissed) */}
        {showMilestone && milestone ? (
          <Card variant="tint" style={styles.milestoneCard} testID="dashboard-milestone">
            <View style={styles.milestoneRow}>
              <Text style={{ fontSize: 26 }} accessibilityElementsHidden>🏆</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardLabel}>Milestone</Text>
                <Text style={[typography.h3, { color: colors.text.primary, marginTop: 2 }]}>{milestone.title}</Text>
                <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 4 }]}>
                  {milestone.narrative}
                </Text>
              </View>
              <Pressable
                onPress={onDismissMilestone}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Dismiss milestone"
              >
                <Ionicons name="close" size={18} color={colors.text.muted} />
              </Pressable>
            </View>
          </Card>
        ) : null}

        {/* Wealth-building rollup (auto-hides when nothing tagged) */}
        {wealthQ.data ? <WealthBuildingCard totals={wealthQ.data} /> : null}

        {/* Top goal */}
        {goalsQ.isLoading ? (
          <SkeletonCard lines={2} />
        ) : topGoal ? (
          <Pressable
            onPress={() => router.push({ pathname: "/(app)/goals/[id]", params: { id: topGoal.id } })}
            style={({ pressed }) => pressed && { opacity: 0.9 }}
            testID="dashboard-top-goal"
            accessibilityRole="button"
            accessibilityLabel={`Goal: ${topGoal.title}. ${formatCurrency(topGoal.currentAmount)} of ${formatCurrency(topGoal.targetAmount)}. Tap to view.`}
          >
            <Card style={styles.card}>
              <View style={styles.goalHead}>
                <View style={styles.goalEmoji}>
                  <Text style={{ fontSize: 22 }}>{topGoal.emoji ?? "🎯"}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardLabel}>Closest goal</Text>
                  <Text style={[typography.h3, { color: colors.text.primary, marginTop: 2 }]} numberOfLines={1}>
                    {topGoal.title}
                  </Text>
                </View>
                <Text style={[typography.bodyEmphasised, { color: colors.brand.green }]}>
                  {Math.round(topGoal.percentComplete)}%
                </Text>
              </View>
              <View style={{ marginTop: 12 }}>
                <ProgressBar
                  value={topGoal.percentComplete / 100}
                  color={topGoal.color || colors.brand.green}
                  height={10}
                />
              </View>
              <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 8 }]}>
                {formatCurrency(topGoal.currentAmount)} of {formatCurrency(topGoal.targetAmount)}
              </Text>
            </Card>
          </Pressable>
        ) : null}

        {/* Recent activity */}
        {txQ.isLoading ? (
          <SkeletonCard lines={5} />
        ) : (txQ.data?.transactions?.length ?? 0) > 0 ? (
          <View>
            <View style={styles.sectionHead}>
              <Text style={styles.sectionLabel}>Recent activity</Text>
              <Pressable
                onPress={() => router.push("/(app)/transactions")}
                accessibilityRole="link"
                accessibilityLabel="See all transactions"
                hitSlop={8}
              >
                <Text style={styles.seeAll}>See all</Text>
              </Pressable>
            </View>
            <Card>
              {(txQ.data?.transactions ?? []).slice(0, 5).map((t, idx) => {
                const isIncome = t.amountCents < 0;
                const display  = Math.abs(t.amountCents);
                const merchant = t.merchantName ?? t.name;
                return (
                  <Pressable
                    key={t.id}
                    testID={`dashboard-tx-${t.id}`}
                    onPress={() => router.push({ pathname: "/(app)/tx/[id]", params: { id: t.id } })}
                    style={({ pressed }) => [styles.txRow, idx > 0 && styles.txDivider, pressed && styles.txPressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`${merchant}, ${isIncome ? "received " : ""}${formatCurrency(display)} on ${formatDate(t.date)}. Tap for details.`}
                  >
                    <MerchantAvatar logoUrl={t.logoUrl} name={merchant} size={38} />
                    <View style={{ flex: 1 }}>
                      <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]} numberOfLines={1}>
                        {merchant}
                      </Text>
                      <Text style={[typography.caption, { color: colors.text.muted, marginTop: 2 }]}>
                        {formatDate(t.date)}
                      </Text>
                    </View>
                    <Text style={[typography.bodyEmphasised, {
                      color: isIncome ? colors.state.success : colors.text.primary,
                      fontVariant: ["tabular-nums"],
                    }]}>
                      {isIncome ? "+" : ""}{formatCurrency(display)}
                    </Text>
                  </Pressable>
                );
              })}
            </Card>
          </View>
        ) : null}

        {/* Plan card (last so it's visible on scroll but not loud) */}
        {bootQ.data?.subscription ? (
          <Card style={styles.planCard}>
            <View style={styles.planIcon}>
              <Ionicons name="sparkles" size={18} color={colors.brand.gold} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardLabel}>Plan</Text>
              <Text style={[typography.h3, { color: colors.text.primary, marginTop: 2 }]}>
                {planLabel(bootQ.data.subscription.plan, bootQ.data.subscription.status)}
              </Text>
              {bootQ.data.subscription.trialEndsAt && bootQ.data.subscription.status === "trialing" ? (
                <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 4 }]}>
                  Trial ends {formatDate(bootQ.data.subscription.trialEndsAt)}
                </Text>
              ) : null}
            </View>
          </Card>
        ) : null}
      </ScrollView>
    </ScreenContainer>
  );
}

function greet(name?: string | null): string {
  const hour = new Date().getHours();
  const period =
    hour < 12 ? "Good morning" :
    hour < 18 ? "Good afternoon" :
                "Good evening";
  if (!name) return period + ".";
  return `${period}, ${name.split(" ")[0]}.`;
}

function todayLabel(): string {
  return new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

type Plan   = NonNullable<BootResponse["subscription"]>["plan"];
type Status = NonNullable<BootResponse["subscription"]>["status"];
function planLabel(plan: Plan, status: Status): string {
  if (status === "trialing")  return "Free trial";
  if (plan === "monthly")     return "Monthly";
  if (plan === "annual")      return "Annual";
  if (plan === "legacy_free") return "Free";
  return plan;
}

const styles = StyleSheet.create({
  content:      { paddingVertical: 16, gap: 16 },
  eyebrow:      { ...typography.overline, color: colors.brand.gold, marginBottom: 4 },
  greeting:     { ...typography.h1, color: colors.text.primary },
  unreadHint:   { marginTop: 8, flexDirection: "row", alignItems: "center", gap: 6 },
  unreadText:   { ...typography.captionStrong, color: colors.brand.green },

  hero:         { padding: 18 },
  heroTopRow:   { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  heroValue:    { ...typography.display, color: colors.brand.black, marginTop: 6, fontVariant: ["tabular-nums"] },
  heroSub:      { ...typography.caption, color: colors.text.secondary, marginTop: 4 },
  heroSplit:    { flexDirection: "row", marginTop: 16, borderTopWidth: 1, borderTopColor: colors.brand.greenBorder, paddingTop: 14 },
  heroSplitCol: { flex: 1 },
  heroSplitDivider: { borderLeftWidth: 1, borderLeftColor: colors.brand.greenBorder, paddingLeft: 16 },
  miniLabel:    { ...typography.overline, color: colors.text.secondary, marginBottom: 4 },
  miniValue:    { ...typography.bodyEmphasised, color: colors.brand.black, fontVariant: ["tabular-nums"] },
  emptyHeroIcon:{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surface.card, alignItems: "center", justifyContent: "center", marginBottom: 12 },

  card:         { padding: 16 },
  milestoneCard:{ padding: 16 },
  milestoneRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  cardLabel:    { ...typography.overline, color: colors.text.muted },
  goalHead:     { flexDirection: "row", alignItems: "center", gap: 12 },
  goalEmoji:    { width: 42, height: 42, borderRadius: radius.md, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },

  sectionHead:  { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 2, marginBottom: 8 },
  sectionLabel: { ...typography.overline, color: colors.text.muted },
  seeAll:       { ...typography.captionStrong, color: colors.brand.green },
  txRow:        { padding: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  txDivider:    { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  txPressed:    { backgroundColor: colors.surface.subtle },

  planCard:     { padding: 16, flexDirection: "row", alignItems: "center", gap: 12 },
  planIcon:     { width: 38, height: 38, borderRadius: radius.md, backgroundColor: colors.brand.goldLight, alignItems: "center", justifyContent: "center" },
  errorWrap:    { flex: 1, justifyContent: "center" },
});

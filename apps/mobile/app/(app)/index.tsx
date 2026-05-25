/**
 * Dashboard — production layout. Boot data drives identity + plan;
 * derived widgets compute from accounts / goals / transactions.
 *
 * Widgets, top → bottom:
 *   1. Greeting + unread notifications hint
 *   2. Net worth (sum of accounts; expense balances are negative)
 *   3. Safe-to-spend (income − fixed expenses − goal contributions,
 *      light approximation pending the dedicated endpoint)
 *   4. Top goal progress (cycle to next on tap → /goals)
 *   5. Recent activity (last 5 transactions)
 *   6. Plan / trial countdown
 */

import { useCallback, useMemo, useState } from "react";
import {
  Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from "react-native";
import { useRouter } from "expo-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ProgressBar } from "@/components/ProgressBar";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard, SkeletonBlock } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import {
  boot, listAccounts, listGoals, listTransactions, upsertNetWorthSnapshot,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { BootResponse } from "@/api/types";
import { formatCurrency, formatDate } from "@/util/format";

export default function DashboardScreen() {
  const router = useRouter();
  const qc     = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  const bootQ = useQuery({ queryKey: qk.boot, queryFn: boot });

  const [accountsQ, goalsQ, txQ] = useQueries({
    queries: [
      { queryKey: qk.accounts.all, queryFn: () => listAccounts().then((r) => r.accounts) },
      { queryKey: qk.goals,        queryFn: () => listGoals().then((r) => r.goals.filter((g) => !g.archivedAt)) },
      { queryKey: qk.transactions.list({}), queryFn: () => listTransactions({ limit: 5 }) },
    ],
  });

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([
      bootQ.refetch(), accountsQ.refetch(), goalsQ.refetch(), txQ.refetch(),
    ]);
    setRefreshing(false);
  }, [bootQ, accountsQ, goalsQ, txQ]);

  // Derived: net worth (assets − liabilities). Credit balances are
  // stored as negative current_balance_cents, so a simple sum works.
  const netCents = useMemo(() => {
    if (!accountsQ.data) return null;
    return accountsQ.data.reduce((s, a) => s + a.currentBalanceCents, 0);
  }, [accountsQ.data]);

  // Fire-and-forget snapshot on first net-worth read each session so
  // long-range trend data accrues even when the user doesn't visit web.
  useMemo(() => {
    if (netCents == null || !accountsQ.data) return;
    const assets = accountsQ.data.filter((a) => a.currentBalanceCents > 0).reduce((s, a) => s + a.currentBalanceCents, 0);
    const debts  = accountsQ.data.filter((a) => a.currentBalanceCents < 0).reduce((s, a) => s + Math.abs(a.currentBalanceCents), 0);
    upsertNetWorthSnapshot({
      netWorthCents: netCents,
      assetsCents:   assets,
      debtsCents:    debts,
    }).catch(() => {});
  }, [netCents, accountsQ.data]);

  // Top goal: pick the one closest to completion but not yet done.
  const topGoal = useMemo(() => {
    if (!goalsQ.data) return null;
    const candidates = goalsQ.data.filter((g) => g.status !== "completed" && g.targetAmountCents > 0);
    if (candidates.length === 0) return null;
    return candidates
      .slice()
      .sort((a, b) => (b.currentAmountCents / b.targetAmountCents) - (a.currentAmountCents / a.targetAmountCents))[0]!;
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

  const greeting = greet(bootQ.data?.profile?.fullName);
  const unread   = bootQ.data?.unreadCount ?? 0;

  return (
    <ScreenContainer>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand.green} />
        }
      >
        <View>
          {bootQ.isLoading && !bootQ.data ? (
            <SkeletonBlock width="60%" height={30} />
          ) : (
            <Text style={[typography.h1, styles.greeting]}>{greeting}</Text>
          )}
          {unread > 0 ? (
            <Pressable
              onPress={() => router.push("/(app)/notifications")}
              style={({ pressed }) => [styles.unreadHint, pressed && { opacity: 0.7 }]}
              testID="dashboard-unread"
              accessibilityRole="button"
              accessibilityLabel={`${unread} new ${unread === 1 ? "notification" : "notifications"}. Tap to view.`}
            >
              <Text style={[typography.caption, { color: colors.brand.green, fontWeight: "600" }]}>
                {unread} {unread === 1 ? "new notification" : "new notifications"} →
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Net worth */}
        {accountsQ.isLoading ? (
          <SkeletonCard lines={2} />
        ) : (accountsQ.data?.length ?? 0) > 0 ? (
          <Pressable
            onPress={() => router.push("/(app)/accounts")}
            style={({ pressed }) => pressed && { opacity: 0.85 }}
            testID="dashboard-networth"
            accessibilityRole="button"
            accessibilityLabel={`Net worth ${formatCurrency(netCents ?? 0)} across ${accountsQ.data?.length ?? 0} ${accountsQ.data?.length === 1 ? "account" : "accounts"}. Tap to view accounts.`}
          >
            <Card style={styles.statCard}>
              <Text style={[typography.caption, styles.statLabel]}>Net worth</Text>
              <Text
                style={[typography.display, styles.statValue, (netCents ?? 0) < 0 && { color: colors.state.error }]}
              >
                {formatCurrency(netCents ?? 0)}
              </Text>
              <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 4 }]}>
                Across {accountsQ.data?.length ?? 0} {accountsQ.data?.length === 1 ? "account" : "accounts"}
              </Text>
            </Card>
          </Pressable>
        ) : (
          <Card style={styles.statCard}>
            <Text style={[typography.h2, { color: colors.brand.green }]}>Connect your first account</Text>
            <Text style={[typography.body, { color: colors.text.secondary, marginTop: 8 }]}>
              Plaid keeps your transactions in sync. Open Accounts to get started.
            </Text>
          </Card>
        )}

        {/* Top goal */}
        {goalsQ.isLoading ? (
          <SkeletonCard lines={2} />
        ) : topGoal ? (
          <Pressable
            onPress={() => router.push({ pathname: "/(app)/goals/[id]", params: { id: topGoal.id } })}
            style={({ pressed }) => pressed && { opacity: 0.85 }}
            testID="dashboard-top-goal"
            accessibilityRole="button"
            accessibilityLabel={`Goal: ${topGoal.name}. ${formatCurrency(topGoal.currentAmountCents)} of ${formatCurrency(topGoal.targetAmountCents)}. Tap to view.`}
          >
            <Card style={styles.statCard}>
              <View style={styles.goalHead}>
                <Text style={{ fontSize: 28 }}>{topGoal.emoji ?? "🎯"}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[typography.caption, styles.statLabel]}>Closest goal</Text>
                  <Text style={[typography.h2, { color: colors.text.primary, marginTop: 4 }]} numberOfLines={1}>
                    {topGoal.name}
                  </Text>
                </View>
              </View>
              <Text style={[typography.body, { color: colors.text.secondary, marginTop: 8 }]}>
                {formatCurrency(topGoal.currentAmountCents)} of {formatCurrency(topGoal.targetAmountCents)}
              </Text>
              <View style={{ marginTop: 8 }}>
                <ProgressBar
                  value={topGoal.currentAmountCents / topGoal.targetAmountCents}
                  color={topGoal.color || colors.brand.green}
                  height={10}
                />
              </View>
            </Card>
          </Pressable>
        ) : null}

        {/* Recent activity */}
        {txQ.isLoading ? (
          <SkeletonCard lines={5} />
        ) : (txQ.data?.transactions.length ?? 0) > 0 ? (
          <View>
            <View style={styles.sectionHead}>
              <Text style={[typography.caption, styles.sectionLabel]}>Recent activity</Text>
              <Pressable
                onPress={() => router.push("/(app)/transactions")}
                accessibilityRole="link"
                accessibilityLabel="See all transactions"
              >
                <Text style={[typography.caption, { color: colors.brand.green, fontWeight: "600" }]}>See all</Text>
              </Pressable>
            </View>
            <Card>
              {(txQ.data?.transactions ?? []).slice(0, 5).map((t, idx) => {
                const isIncome = t.amountCents < 0;
                const display  = Math.abs(t.amountCents);
                return (
                  <Pressable
                    key={t.id}
                    testID={`dashboard-tx-${t.id}`}
                    onPress={() => router.push({ pathname: "/(app)/tx/[id]", params: { id: t.id } })}
                    style={[styles.txRow, idx > 0 && styles.txDivider]}
                    accessibilityRole="button"
                    accessibilityLabel={`${t.merchantName ?? t.name}, ${isIncome ? "received " : ""}${formatCurrency(display)} on ${formatDate(t.date)}. Tap for details.`}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[typography.body, { color: colors.text.primary }]} numberOfLines={1}>
                        {t.merchantName ?? t.name}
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
            <Text style={[typography.caption, styles.statLabel]}>Plan</Text>
            <Text style={[typography.h2, { color: colors.text.primary, marginTop: 6 }]}>
              {planLabel(bootQ.data.subscription.plan, bootQ.data.subscription.status)}
            </Text>
            {bootQ.data.subscription.trialEndsAt && bootQ.data.subscription.status === "trialing" ? (
              <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 6 }]}>
                Trial ends {formatDate(bootQ.data.subscription.trialEndsAt)}
              </Text>
            ) : null}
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
  greeting:     { color: colors.brand.green },
  unreadHint:   { marginTop: 4 },
  statCard:     { padding: 16 },
  statLabel:    { color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1, fontWeight: "700" },
  statValue:    { color: colors.brand.green, marginTop: 4, fontVariant: ["tabular-nums"] },
  goalHead:     { flexDirection: "row", alignItems: "center", gap: 12 },
  sectionHead:  { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 4, marginBottom: 6 },
  sectionLabel: { color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1, fontWeight: "700" },
  txRow:        { padding: 14, flexDirection: "row", alignItems: "center" },
  txDivider:    { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  planCard:     { padding: 16 },
  errorWrap:    { flex: 1, justifyContent: "center" },
});

/**
 * Subscriptions / recurring merchants. Reads from /api/insights/recurring
 * and surfaces the same "wasted subs / price hikes" rollup the web shows.
 */

import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { MerchantAvatar } from "@/components/MerchantAvatar";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { listRecurring } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { RecurringMerchant } from "@/api/types";
import { formatCurrency, formatDate } from "@/util/format";

export default function RecurringScreen() {
  const query = useQuery({
    queryKey: qk.recurring,
    queryFn:  () => listRecurring().then((r) => r.merchants),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Subscriptions" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const merchants = query.data ?? [];
  const totalMonthly = merchants.reduce((s, m) => s + m.monthlyCents, 0);
  const staleCount   = merchants.filter((m) => m.stale).length;
  const hikedCount   = merchants.filter((m) => m.priceChange && m.priceChange.pctDelta >= 0.1).length;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Subscriptions" }} />

      {query.isLoading ? (
        <View style={styles.skel}><SkeletonList rows={5} /></View>
      ) : merchants.length === 0 ? (
        <EmptyState
          title="No Subscriptions Detected"
          body="Recurring charges show up here automatically as transactions sync. Give it a few weeks."
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          <Card variant="tint" style={styles.summary}>
            <Text style={[typography.overline, { color: colors.text.secondary }]}>
              Monthly total
            </Text>
            <Text style={[typography.display, { color: colors.brand.black, marginTop: 6, fontVariant: ["tabular-nums"] }]}>
              {formatCurrency(totalMonthly)}
            </Text>
            <View style={{ flexDirection: "row", marginTop: 12, gap: 8 }}>
              {staleCount > 0 ? (
                <View style={[styles.pill, { backgroundColor: colors.state.warnLight }]}>
                  <Text style={[styles.pillText, { color: colors.brand.gold }]}>{staleCount} unused</Text>
                </View>
              ) : null}
              {hikedCount > 0 ? (
                <View style={[styles.pill, { backgroundColor: colors.state.errorLight }]}>
                  <Text style={[styles.pillText, { color: colors.state.error }]}>{hikedCount} went up</Text>
                </View>
              ) : null}
            </View>
          </Card>

          <Card>
            {merchants.map((m, idx) => <RecurringRow key={m.key} m={m} first={idx === 0} />)}
          </Card>
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

function RecurringRow({ m, first }: { m: RecurringMerchant; first: boolean }) {
  const pct = m.priceChange?.pctDelta ?? 0;
  return (
    <View style={[styles.row, !first && styles.rowDivider]}>
      <MerchantAvatar logoUrl={null} name={m.display} size={38} />
      <View style={{ flex: 1 }}>
        <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]} numberOfLines={1}>
          {m.display}
        </Text>
        <Text style={[typography.caption, { color: colors.text.muted, marginTop: 2 }]}>
          {m.frequencyMonths === 1 ? "Monthly" : `Every ${m.frequencyMonths} months`}
          {" · Last seen "}{formatDate(m.lastSeenDate)}
        </Text>
        <View style={{ flexDirection: "row", marginTop: 6, gap: 6, flexWrap: "wrap" }}>
          {m.stale ? (
            <View style={[styles.tinyPill, { backgroundColor: colors.state.warnLight }]}>
              <Text style={[styles.tinyText, { color: colors.brand.gold }]}>Unused</Text>
            </View>
          ) : null}
          {m.priceChange && pct >= 0.1 ? (
            <View style={[styles.tinyPill, { backgroundColor: colors.state.errorLight }]}>
              <Text style={[styles.tinyText, { color: colors.state.error }]}>+{(pct * 100).toFixed(0)}%</Text>
            </View>
          ) : null}
        </View>
      </View>
      <Text style={[typography.bodyEmphasised, { color: colors.text.primary, fontVariant: ["tabular-nums"] }]}>
        {formatCurrency(m.monthlyCents)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  list:       { padding: 16, gap: 16 },
  skel:       { paddingTop: 12 },
  summary:    { padding: 18 },
  row:        { padding: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  pill:       { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  pillText:   { fontFamily: fontFamily.semibold, fontSize: 12 },
  tinyPill:   { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  tinyText:   { fontFamily: fontFamily.semibold, fontSize: 10 },
  errorWrap:  { flex: 1, justifyContent: "center" },
});

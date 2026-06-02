/**
 * Accounts list — grouped by institution. Tap row → detail, tap "+" →
 * manual add. Pull-to-refresh re-reads cached balances from the DB (no
 * Plaid call); there is no manual Plaid balance-refresh to avoid per-call
 * cost.
 */

import { useMemo } from "react";
import {
  FlatList, Pressable, RefreshControl, StyleSheet, Text, View,
} from "react-native";
import { Link, Stack, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ErrorView } from "@/components/ErrorView";
import { EmptyState } from "@/components/EmptyState";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius } from "@/theme/tokens";
import { listAccounts } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { Account } from "@/api/types";
import { formatCurrency, formatRelativeTime } from "@/util/format";

interface Section {
  institutionName: string;
  accounts: Account[];
  totalCents: number;
}

export default function AccountsScreen() {
  const router = useRouter();
  const query = useQuery({
    queryKey: qk.accounts.all,
    queryFn:  () => listAccounts().then((r) => r.accounts),
  });

  const sections = useMemo<Section[]>(() => {
    if (!query.data) return [];
    const groups = new Map<string, Section>();
    for (const a of query.data) {
      const key = a.institutionName ?? "Manual";
      const sec = groups.get(key) ?? { institutionName: key, accounts: [], totalCents: 0 };
      sec.accounts.push(a);
      sec.totalCents += a.currentBalanceCents;
      groups.set(key, sec);
    }
    return Array.from(groups.values()).sort((a, b) => a.institutionName.localeCompare(b.institutionName));
  }, [query.data]);

  if (query.isError) {
    return (
      <ScreenContainer>
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load accounts."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Link href="/(app)/accounts/new" asChild>
              <Pressable hitSlop={12} accessibilityLabel="Add account" testID="accounts-add" style={styles.addBtn}>
                <Ionicons name="add" size={22} color={colors.text.inverse} />
              </Pressable>
            </Link>
          ),
        }}
      />

      {query.isLoading ? (
        <View style={styles.skelWrap}>
          <SkeletonList rows={4} />
          <View style={{ height: 16 }} />
          <SkeletonList rows={3} />
        </View>
      ) : (query.data?.length ?? 0) === 0 ? (
        <EmptyState
          icon="wallet-outline"
          title="No accounts yet"
          body="Connect a bank with Plaid or add one manually to start tracking."
          ctaLabel="Add account"
          onCtaPress={() => router.push("/(app)/accounts/new")}
        />
      ) : (
        <FlatList
          testID="accounts-list"
          data={sections}
          keyExtractor={(s) => s.institutionName}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
          ListHeaderComponent={
            <TotalCard
              total={(query.data ?? []).reduce((s, a) => s + a.currentBalanceCents, 0)}
              count={(query.data ?? []).length}
            />
          }
          renderItem={({ item }) => (
            <View style={styles.section}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionLabel}>{item.institutionName}</Text>
                <Text style={[typography.captionStrong, styles.sectionTotal]}>{formatCurrency(item.totalCents)}</Text>
              </View>
              <Card>
                {item.accounts.map((a, idx) => (
                  <Pressable
                    key={a.id}
                    testID={`account-row-${a.id}`}
                    onPress={() => router.push({ pathname: "/(app)/accounts/[id]", params: { id: a.id } })}
                    style={({ pressed }) => [styles.row, idx > 0 && styles.rowDivider, pressed && styles.rowPressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`${a.name}, ${formatCurrency(a.currentBalanceCents)}${a.mask ? `, ending in ${a.mask}` : ""}`}
                    accessibilityHint="Tap to view account details"
                  >
                    <View style={styles.acctChip}>
                      <Ionicons name={iconForAccount(a)} size={18} color={colors.brand.green} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[typography.body, typography.weightMedium, styles.rowName]} numberOfLines={1}>{a.name}</Text>
                      <Text style={[typography.caption, styles.rowMeta]} numberOfLines={1}>
                        {a.subtype ?? a.type}
                        {a.mask ? ` · ••${a.mask}` : ""}
                        {a.balanceUpdatedAt ? ` · ${formatRelativeTime(a.balanceUpdatedAt)}` : ""}
                      </Text>
                    </View>
                    <Text style={[typography.bodyEmphasised, styles.rowBalance, a.currentBalanceCents < 0 && { color: colors.state.error }]}>
                      {formatCurrency(a.currentBalanceCents)}
                    </Text>
                  </Pressable>
                ))}
              </Card>
            </View>
          )}
        />
      )}
    </ScreenContainer>
  );
}

function TotalCard({ total, count }: { total: number; count: number }) {
  return (
    <Card variant="tint" style={styles.totalCard}>
      <Text style={[typography.overline, { color: colors.text.secondary }]}>
        Net across {count} {count === 1 ? "account" : "accounts"}
      </Text>
      <Text style={[typography.display, { color: total < 0 ? colors.state.error : colors.brand.black, marginTop: 6, fontVariant: ["tabular-nums"] }]}>
        {formatCurrency(total)}
      </Text>
    </Card>
  );
}

function iconForAccount(a: Account): keyof typeof Ionicons.glyphMap {
  const t = `${a.subtype ?? ""} ${a.type ?? ""}`.toLowerCase();
  if (t.includes("credit") || t.includes("card")) return "card-outline";
  if (t.includes("loan") || t.includes("mortgage")) return "home-outline";
  if (t.includes("invest") || t.includes("brokerage") || t.includes("401") || t.includes("ira")) return "trending-up-outline";
  if (t.includes("saving")) return "save-outline";
  return "wallet-outline";
}

const styles = StyleSheet.create({
  addBtn:       { width: 34, height: 34, borderRadius: 17, marginRight: 12, backgroundColor: colors.brand.green, alignItems: "center", justifyContent: "center" },
  list:         { paddingVertical: 16, gap: 16 },
  skelWrap:     { paddingTop: 12 },
  totalCard:    { padding: 18 },
  section:      { gap: 8 },
  sectionHead:  { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 4 },
  sectionLabel: { ...typography.overline, color: colors.text.muted },
  sectionTotal: { color: colors.text.secondary, fontVariant: ["tabular-nums"] },
  acctChip:     { width: 38, height: 38, borderRadius: radius.md, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center", marginRight: 12 },
  row:          { padding: 14, flexDirection: "row", alignItems: "center" },
  rowDivider:   { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  rowPressed:   { backgroundColor: colors.surface.subtle },
  rowName:      { color: colors.text.primary },
  rowMeta:      { color: colors.text.muted, marginTop: 2 },
  rowBalance:   { color: colors.text.primary, fontVariant: ["tabular-nums"] },
  errorWrap:    { flex: 1, justifyContent: "center" },
});

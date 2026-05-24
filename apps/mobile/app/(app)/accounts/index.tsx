/**
 * Accounts list — grouped by institution. Tap row → detail, tap "+" →
 * manual add. Plaid-connected institutions show a "Refresh" affordance.
 */

import { useMemo } from "react";
import {
  FlatList, Pressable, RefreshControl, StyleSheet, Text, View,
} from "react-native";
import { Link, Stack, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { EmptyState } from "@/components/EmptyState";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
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
              <Pressable hitSlop={12} accessibilityLabel="Add account" testID="accounts-add">
                <Text style={styles.plus}>+</Text>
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
                <Text style={[typography.caption, styles.sectionLabel]}>{item.institutionName}</Text>
                <Text style={[typography.caption, styles.sectionTotal]}>{formatCurrency(item.totalCents)}</Text>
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
                    <View style={{ flex: 1 }}>
                      <Text style={[typography.body, styles.rowName]}>{a.name}</Text>
                      <Text style={[typography.caption, styles.rowMeta]}>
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
    <Card style={styles.totalCard}>
      <Text style={[typography.caption, { color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1 }]}>
        Net across {count} {count === 1 ? "account" : "accounts"}
      </Text>
      <Text style={[typography.display, { color: total < 0 ? colors.state.error : colors.brand.green, marginTop: 4 }]}>
        {formatCurrency(total)}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  plus:         { fontSize: 28, color: colors.brand.green, paddingHorizontal: 12 },
  list:         { paddingVertical: 16, gap: 16 },
  skelWrap:     { paddingTop: 12 },
  totalCard:    { padding: 16 },
  section:      { gap: 8 },
  sectionHead:  { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 4 },
  sectionLabel: { color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1 },
  sectionTotal: { color: colors.text.secondary, fontVariant: ["tabular-nums"] },
  row:          { padding: 16, flexDirection: "row", alignItems: "center" },
  rowDivider:   { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  rowPressed:   { backgroundColor: colors.surface.divider },
  rowName:      { color: colors.text.primary },
  rowMeta:      { color: colors.text.muted, marginTop: 2 },
  rowBalance:   { color: colors.text.primary, fontVariant: ["tabular-nums"] },
  errorWrap:    { flex: 1, justifyContent: "center" },
});

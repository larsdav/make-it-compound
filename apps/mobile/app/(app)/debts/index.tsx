/**
 * Debts list. Each row: name, balance, APR, min payment. Total debt
 * card at the top. Tap "+" → new debt.
 */

import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, Stack, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { radius } from "@/theme/tokens";
import { listDebts } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { formatCurrency } from "@/util/format";

export default function DebtsScreen() {
  const router = useRouter();
  const query = useQuery({
    queryKey: qk.debts,
    queryFn:  () => listDebts().then((r) => r.debts),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Debts" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load debts."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const total = (query.data ?? []).reduce((s, d) => s + d.balanceCents, 0);

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerShown: true, title: "Debts",
          headerRight: () => (
            <Link href="/(app)/debts/new" asChild>
              <Pressable hitSlop={12} accessibilityLabel="New debt" testID="debts-add" style={styles.addBtn}>
                <Ionicons name="add" size={22} color={colors.text.inverse} />
              </Pressable>
            </Link>
          ),
        }}
      />

      {query.isLoading ? (
        <View style={styles.skel}><SkeletonList rows={4} /></View>
      ) : (query.data?.length ?? 0) === 0 ? (
        <EmptyState
          icon="trending-down-outline"
          title="No debts tracked"
          body="Add credit cards, loans, or anything you owe so payoff math stays accurate."
          ctaLabel="Add a debt"
          onCtaPress={() => router.push("/(app)/debts/new")}
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          <Card variant="tint" style={styles.total}>
            <Text style={[typography.overline, { color: colors.text.secondary }]}>
              Total debt
            </Text>
            <Text style={[typography.display, { color: colors.state.error, marginTop: 6, fontVariant: ["tabular-nums"] }]}>
              {formatCurrency(total)}
            </Text>
          </Card>

          {(query.data ?? []).map((d) => (
            <Pressable
              key={d.id}
              onPress={() => router.push({ pathname: "/(app)/debts/[id]", params: { id: d.id } })}
              testID={`debt-${d.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${d.name}, balance ${formatCurrency(d.balanceCents)}, APR ${(d.aprBasisPoints / 100).toFixed(2)} percent. Tap for details.`}
            >
              <Card style={styles.row}>
                <View style={styles.debtChip}>
                  <Ionicons name="card-outline" size={18} color={colors.state.error} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]} numberOfLines={1}>{d.name}</Text>
                  <Text style={[typography.caption, { color: colors.text.muted, marginTop: 2 }]}>
                    {(d.aprBasisPoints / 100).toFixed(2)}% APR · min {formatCurrency(d.minPaymentCents)}
                  </Text>
                </View>
                <Text style={[typography.bodyEmphasised, { color: colors.text.primary, fontVariant: ["tabular-nums"] }]}>
                  {formatCurrency(d.balanceCents)}
                </Text>
              </Card>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  addBtn:    { width: 34, height: 34, borderRadius: 17, marginRight: 12, backgroundColor: colors.brand.green, alignItems: "center", justifyContent: "center" },
  list:      { padding: 16, gap: 12 },
  skel:      { paddingTop: 12 },
  total:     { padding: 18 },
  row:       { padding: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  debtChip:  { width: 38, height: 38, borderRadius: radius.md, backgroundColor: colors.state.errorLight, alignItems: "center", justifyContent: "center" },
  errorWrap: { flex: 1, justifyContent: "center" },
});

/**
 * Insights — surfaces the AI weekly insight (cached server-side for ~8d)
 * + a few derived stats: top merchants this month, biggest category
 * delta vs last month. Read-only; the heavy server work happens in the
 * existing /api/insights/* routes.
 */

import {
  RefreshControl, ScrollView, StyleSheet, Text, View,
} from "react-native";
import { Stack } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard } from "@/components/Skeleton";
import { ListRow } from "@/components/ListRow";
import { MerchantAvatar } from "@/components/MerchantAvatar";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { api } from "@/api/client";
import { formatCurrency } from "@/util/format";

interface InsightResponse {
  generatedAt: string | null;
  headline:    string | null;
  body:        string | null;
  topMerchants: Array<{ key: string; display: string; totalCents: number; txCount: number }>;
  categoryShifts: Array<{ categoryId: string; name: string; deltaCents: number; pct: number }>;
}

export default function InsightsScreen() {
  const query = useQuery({
    queryKey: ["insights"],
    queryFn:  () => api<InsightResponse>("/api/insights/latest"),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Insights" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load insights."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const i = query.data;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Insights" }} />

      {query.isLoading ? (
        <View style={{ padding: 16, gap: 16 }}>
          <SkeletonCard lines={3} />
          <SkeletonCard lines={4} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          {i?.headline ? (
            <Card variant="tint" style={styles.aiCard}>
              <View style={styles.aiHead}>
                <Ionicons name="sparkles" size={14} color={colors.brand.gold} />
                <Text style={styles.aiLabel}>This week</Text>
              </View>
              <Text style={[typography.h2, { color: colors.text.primary, marginTop: 8 }]}>
                {i.headline}
              </Text>
              {i.body ? (
                <Text style={[typography.body, { color: colors.text.secondary, marginTop: 8, lineHeight: 22 }]}>
                  {i.body}
                </Text>
              ) : null}
            </Card>
          ) : (
            <EmptyState
              icon="bulb-outline"
              title="Insights are warming up"
              body="We need a few weeks of transactions to spot patterns. Check back next Monday."
            />
          )}

          {(i?.topMerchants?.length ?? 0) > 0 ? (
            <View>
              <Text style={styles.sectionLabel}>Top merchants this month</Text>
              <Card>
                {(i?.topMerchants ?? []).slice(0, 5).map((m, idx) => (
                  <ListRow
                    key={m.key}
                    title={m.display}
                    subtitle={`${m.txCount} ${m.txCount === 1 ? "transaction" : "transactions"}`}
                    leading={<MerchantAvatar logoUrl={null} name={m.display} size={38} />}
                    divider={idx > 0}
                    right={
                      <Text style={[typography.bodyEmphasised, { color: colors.text.primary, fontVariant: ["tabular-nums"] }]}>
                        {formatCurrency(m.totalCents)}
                      </Text>
                    }
                    testID={`insight-merchant-${m.key}`}
                  />
                ))}
              </Card>
            </View>
          ) : null}

          {(i?.categoryShifts?.length ?? 0) > 0 ? (
            <View>
              <Text style={styles.sectionLabel}>Vs last month</Text>
              <Card>
                {(i?.categoryShifts ?? []).slice(0, 5).map((c, idx) => {
                  const up = c.deltaCents > 0;
                  return (
                    <ListRow
                      key={c.categoryId}
                      title={c.name}
                      subtitle={`${up ? "+" : ""}${(c.pct * 100).toFixed(0)}%`}
                      divider={idx > 0}
                      right={
                        <Text style={[typography.bodyEmphasised, {
                          color: up ? colors.state.error : colors.state.success,
                          fontVariant: ["tabular-nums"],
                        }]}>
                          {up ? "+" : ""}{formatCurrency(c.deltaCents)}
                        </Text>
                      }
                      testID={`insight-shift-${c.categoryId}`}
                    />
                  );
                })}
              </Card>
            </View>
          ) : null}
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:      { padding: 16, gap: 16 },
  aiCard:       { padding: 18 },
  aiHead:       { flexDirection: "row", alignItems: "center", gap: 6 },
  aiLabel:      { ...typography.overline, color: colors.brand.gold },
  sectionLabel: { ...typography.overline, color: colors.text.muted, paddingHorizontal: 4, marginBottom: 8 },
});

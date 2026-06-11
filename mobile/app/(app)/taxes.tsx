import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Card, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function TaxesScreen() {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);

  const summary = useQuery({
    queryKey: queryKeys.taxSummary(year),
    queryFn: () => api.taxSummary.get(year),
    staleTime: 60 * 60 * 1000,
  });

  return (
    <Screen>
      <Header title="Tax summary" />
      {/* Year selector */}
      <View className="flex-row items-center justify-between px-4 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Previous year"
          onPress={() => setYear((y) => y - 1)}
          disabled={year <= currentYear - 5}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, opacity: year <= currentYear - 5 ? 0.3 : 1 }}
        >
          <Text className="font-sans text-2xl text-primary">‹</Text>
        </Pressable>
        <Text className="font-sans text-lg font-semibold text-foreground">{year}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next year"
          onPress={() => setYear((y) => y + 1)}
          disabled={year >= currentYear}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, opacity: year >= currentYear ? 0.3 : 1 }}
        >
          <Text className="font-sans text-2xl text-primary">›</Text>
        </Pressable>
      </View>

      {summary.isLoading ? (
        <View className="gap-3 px-4">
          <Skeleton width="100%" height={110} borderRadius={16} />
          <Skeleton width="100%" height={220} borderRadius={16} />
        </View>
      ) : summary.isError ? (
        <ErrorState onRetry={() => void summary.refetch()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          refreshControl={
            <RefreshControl
              refreshing={summary.isRefetching}
              onRefresh={() => void summary.refetch()}
              tintColor={colors.primary}
            />
          }
        >
          {(summary.data?.lines.length ?? 0) === 0 ? (
            <EmptyState
              icon="🧾"
              title={`No deductible spending tagged for ${year}`}
              body="Assign a tax line to a category (Settings → Categories on the web) and qualifying transactions roll up here automatically."
            />
          ) : (
            <>
              <View className="flex-row gap-3">
                <Card style={{ flex: 1 }}>
                  <Text className="font-sans text-xs text-muted-foreground">Deductible spend</Text>
                  <Text className="font-sans text-xl font-bold text-foreground">
                    {formatCurrency(summary.data!.totalDeductibleCents, { compact: true })}
                  </Text>
                </Card>
                <Card style={{ flex: 1 }}>
                  <Text className="font-sans text-xs text-muted-foreground">Est. tax savings</Text>
                  <Text className="font-sans text-xl font-bold" style={{ color: colors.success }}>
                    {formatCurrency(summary.data!.totalSavingsCents, { compact: true })}
                  </Text>
                  <Text className="font-sans text-[10px] text-muted-foreground">
                    at {(summary.data!.marginalRateBp / 100).toFixed(0)}% marginal rate
                  </Text>
                </Card>
              </View>

              <Text className="mb-2 mt-5 font-sans text-base font-semibold text-foreground">
                By tax line
              </Text>
              <Card style={{ paddingVertical: 4 }}>
                {summary.data!.lines.map((l, i) => (
                  <View
                    key={l.taxLine}
                    className={`flex-row items-center justify-between py-3 ${i > 0 ? "border-t border-border" : ""}`}
                  >
                    <View className="flex-1 pr-2">
                      <Text className="font-sans text-sm font-medium text-foreground">{l.label}</Text>
                      <Text className="font-sans text-xs text-muted-foreground">
                        {l.txCount} {l.txCount === 1 ? "transaction" : "transactions"}
                      </Text>
                    </View>
                    <View className="items-end">
                      <Text className="font-sans text-sm font-semibold text-foreground">
                        {formatCurrency(l.totalCents)}
                      </Text>
                      <Text className="font-sans text-xs" style={{ color: colors.success }}>
                        saves ~{formatCurrency(l.estSavingsCents, { compact: true })}
                      </Text>
                    </View>
                  </View>
                ))}
              </Card>
              <Text className="mt-4 px-2 text-center font-sans text-xs text-muted-foreground">
                Estimates only — not tax advice. Confirm with your tax professional.
              </Text>
            </>
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

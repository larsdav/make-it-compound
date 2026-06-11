import { useMemo } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Badge, Card, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { colors } from "@/constants/colors";

function ordinal(day: number): string {
  if (day % 10 === 1 && day !== 11) return `${day}st`;
  if (day % 10 === 2 && day !== 12) return `${day}nd`;
  if (day % 10 === 3 && day !== 13) return `${day}rd`;
  return `${day}th`;
}

/** Cadence label matching the web bills page: frequencyDays wins when set
 *  (weekly/biweekly/semi-monthly), else frequencyMonths. */
function cadenceLabel(frequencyMonths: number, frequencyDays: number | null): string {
  if (frequencyDays && frequencyDays > 0) {
    if (frequencyDays === 7) return "Weekly";
    if (frequencyDays === 14) return "Biweekly";
    if (frequencyDays === 15) return "Twice a month";
    return `Every ${frequencyDays} days`;
  }
  if (frequencyMonths <= 1) return "Monthly";
  if (frequencyMonths === 3) return "Quarterly";
  if (frequencyMonths === 12) return "Yearly";
  return `Every ${frequencyMonths} months`;
}

export default function BillsScreen() {
  const bills = useQuery({
    queryKey: queryKeys.bills,
    queryFn: api.bills.list,
    staleTime: 30 * 60 * 1000,
  });

  const today = new Date().getDate();
  const sorted = useMemo(() => {
    const rows = bills.data?.bills ?? [];
    // Upcoming-this-month first (by day), then already-paid, mirroring the
    // web bills page's reading order.
    return [...rows].sort((a, b) => {
      if (a.seenThisMonth !== b.seenThisMonth) return a.seenThisMonth ? 1 : -1;
      return a.typicalDay - b.typicalDay;
    });
  }, [bills.data]);

  const upcoming = sorted.filter((b) => !b.seenThisMonth && b.typicalDay >= today);
  const monthlyTotal = (bills.data?.bills ?? [])
    .filter((b) => b.frequencyMonths <= 1)
    .reduce((s, b) => s + b.typicalCents, 0);

  if (bills.isLoading) {
    return (
      <Screen>
        <Header title="Bills" />
        <View className="gap-3 px-4 pt-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} width="100%" height={72} borderRadius={16} />
          ))}
        </View>
      </Screen>
    );
  }
  if (bills.isError) {
    return (
      <Screen>
        <Header title="Bills" />
        <ErrorState onRetry={() => void bills.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Bills" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={bills.isRefetching}
            onRefresh={() => void bills.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {sorted.length === 0 ? (
          <EmptyState
            icon="📅"
            title="No recurring bills detected yet"
            body="Once a bill charges you a few months in a row, Compound spots the rhythm and reminds you before it hits."
          />
        ) : (
          <>
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-xs text-muted-foreground">Monthly bills total</Text>
              <Text className="font-sans text-2xl font-bold text-foreground">
                {formatCurrency(monthlyTotal)}
              </Text>
              {upcoming.length > 0 ? (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  {upcoming.length} still to come this month (
                  {formatCurrency(upcoming.reduce((s, b) => s + b.typicalCents, 0), { compact: true })})
                </Text>
              ) : (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  Everything expected this month has landed.
                </Text>
              )}
            </Card>

            {sorted.map((b) => (
              <Card key={`${b.merchant}-${b.typicalCents}`} style={{ marginBottom: 10 }}>
                <View className="flex-row items-center justify-between">
                  <View className="flex-1 flex-row items-center gap-2 pr-2">
                    <Text className="text-xl">{b.icon}</Text>
                    <View className="flex-1">
                      <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
                        {b.merchant}
                      </Text>
                      <Text className="font-sans text-xs text-muted-foreground">
                        {cadenceLabel(b.frequencyMonths, b.frequencyDays)}
                        {!b.frequencyDays ? ` · around the ${ordinal(b.typicalDay)}` : ""}
                        {b.category ? ` · ${b.category}` : ""}
                      </Text>
                    </View>
                  </View>
                  <View className="items-end">
                    <Text className="font-sans text-base font-bold text-foreground">
                      {formatCurrency(b.typicalCents)}
                    </Text>
                    {b.seenThisMonth ? (
                      <Badge label="Paid" variant="success" />
                    ) : b.typicalDay >= today ? (
                      <Badge label="Upcoming" variant="info" />
                    ) : null}
                  </View>
                </View>
              </Card>
            ))}

            {(bills.data?.income.length ?? 0) > 0 ? (
              <>
                <Text className="mb-2 mt-4 font-sans text-base font-semibold text-foreground">
                  Recurring income
                </Text>
                {bills.data!.income.map((i) => (
                  <Card key={`${i.source}-${i.typicalCents}`} style={{ marginBottom: 10 }}>
                    <View className="flex-row items-center justify-between">
                      <View className="flex-1 flex-row items-center gap-2 pr-2">
                        <Text className="text-xl">{i.icon}</Text>
                        <View className="flex-1">
                          <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
                            {i.source}
                          </Text>
                          <Text className="font-sans text-xs text-muted-foreground">
                            {i.frequencyDays && i.frequencyDays > 0
                              ? cadenceLabel(1, i.frequencyDays)
                              : `Around the ${ordinal(i.typicalDay)}`}
                          </Text>
                        </View>
                      </View>
                      <Text className="font-sans text-base font-bold" style={{ color: colors.success }}>
                        +{formatCurrency(i.typicalCents)}
                      </Text>
                    </View>
                  </Card>
                ))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

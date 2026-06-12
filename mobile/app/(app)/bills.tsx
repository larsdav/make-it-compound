import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  billChargeCents,
  billOccurrenceDays,
  billsMonthTotalCents,
  currentMonthKey,
  formatCurrency,
  ordinal,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { RecurringOverrideSheet } from "@/components/RecurringOverrideSheet";
import { Badge, Button, Card, EmptyState, ErrorState, useToast } from "@/components/ui";
import { CardListSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";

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
  const toast = useToast();
  const bills = useQuery({
    queryKey: queryKeys.bills,
    queryFn: api.bills.list,
    staleTime: 30 * 60 * 1000,
  });

  // Tap a bill row to correct it (pin frequency / "this isn't a bill").
  const [overrideTarget, setOverrideTarget] = useState<{
    merchant: string;
    frequencyMonths: number;
    frequencyDays: number | null;
  } | null>(null);
  const [lastExcluded, setLastExcluded] = useState<string | null>(null);

  const undoExclude = useMutation({
    mutationFn: (merchant: string) =>
      api.recurring.setOverride({ merchantKey: merchant, op: "clear" }),
    onSuccess: () => {
      setLastExcluded(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.bills });
      void queryClient.invalidateQueries({ queryKey: queryKeys.recurring });
      void queryClient.invalidateQueries({ queryKey: queryKeys.forecast });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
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

  // This month's projected total — same occurrence math as the web bills
  // calendar (weekly bills counted per occurrence, quarterly bills only in
  // months their cadence hits). A flat sum of typicalCents would understate
  // weekly bills ~4× and count quarterly bills in their off months.
  const ym = currentMonthKey();
  const monthTotal = billsMonthTotalCents(bills.data?.bills ?? [], ym);
  // Still-to-come = remaining occurrence days this month, skipping monthly+
  // bills that already charged (seenThisMonth).
  const remainingCents = (bills.data?.bills ?? []).reduce((sum, b) => {
    const days = billOccurrenceDays(b, ym).filter((d) => d >= today);
    if (b.frequencyDays && b.frequencyDays > 0) {
      return sum + days.length * billChargeCents(b);
    }
    return b.seenThisMonth ? sum : sum + days.length * billChargeCents(b);
  }, 0);

  if (bills.isLoading) {
    return (
      <Screen>
        <Header title="Bills" />
        <CardListSkeleton label="Loading bills" rows={4} headerLine />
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
            title="No Recurring Bills Detected Yet"
            body="Once a bill charges you a few months in a row, Compound spots the rhythm and reminds you before it hits."
          />
        ) : (
          <>
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-xs text-muted-foreground">This month&apos;s bills</Text>
              <Text className="font-sans text-2xl font-bold text-foreground">
                {formatCurrency(monthTotal)}
              </Text>
              {remainingCents > 0 ? (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  {formatCurrency(remainingCents, { compact: true })} still to come this month
                </Text>
              ) : (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  Everything expected this month has landed.
                </Text>
              )}
            </Card>

            {/* Plan-ahead coverage (web parity): detected bills not in the
                fixed-bills bucket eat the day-to-day budget. Absent for
                other methods and on older servers (optional wire field). */}
            {bills.data?.planAheadCoverage && bills.data.planAheadCoverage.uncovered.length > 0 ? (
              <Card style={{ marginBottom: 12 }}>
                <Text className="font-sans text-xs font-semibold uppercase tracking-wider text-primary">
                  Not in your plan
                </Text>
                <Text className="mt-1 font-sans text-sm text-foreground">
                  {bills.data.planAheadCoverage.uncovered.length}{" "}
                  recurring bill{bills.data.planAheadCoverage.uncovered.length === 1 ? "" : "s"} (~
                  {formatCurrency(bills.data.planAheadCoverage.uncoveredMonthlyCents, { compact: true })}/mo —{" "}
                  {bills.data.planAheadCoverage.uncovered.slice(0, 3).map((u) => u.merchant).join(", ")}
                  {bills.data.planAheadCoverage.uncovered.length > 3 ? ", …" : ""}) aren&apos;t in
                  your fixed-bills bucket, so they come out of day-to-day spending.
                </Text>
              </Card>
            ) : null}

            {lastExcluded ? (
              <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={2}>
                    {lastExcluded} marked as not a bill.
                  </Text>
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={undoExclude.isPending}
                    onPress={() => undoExclude.mutate(lastExcluded)}
                  >
                    Undo
                  </Button>
                </View>
              </Card>
            ) : null}

            {sorted.map((b) => (
              <Pressable
                key={`${b.merchant}-${b.typicalCents}`}
                accessibilityRole="button"
                accessibilityLabel={`Correct ${b.merchant}`}
                onPress={() =>
                  setOverrideTarget({
                    merchant: b.merchant,
                    frequencyMonths: b.frequencyMonths,
                    frequencyDays: b.frequencyDays,
                  })
                }
                className="active:opacity-70"
              >
              <Card style={{ marginBottom: 10 }}>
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
              </Pressable>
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

      <RecurringOverrideSheet
        isOpen={overrideTarget !== null}
        onClose={() => setOverrideTarget(null)}
        merchant={overrideTarget?.merchant ?? null}
        frequencyMonths={overrideTarget?.frequencyMonths}
        frequencyDays={overrideTarget?.frequencyDays}
        onExcluded={(merchant) => setLastExcluded(merchant)}
      />
    </Screen>
  );
}

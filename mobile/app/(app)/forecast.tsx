import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { PlannedEventSheet } from "@/components/PlannedEventSheet";
import { Badge, Card, EmptyState, ErrorState } from "@/components/ui";
import { MerchantAvatar } from "@/components/ui/MerchantAvatar";
import { ChartReportSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/**
 * 12-week cash-flow forecast — same lib/forecast-build.ts projection as the
 * web page (via GET /api/forecast). Mobile renders the default scenario
 * (no toggles) plus the Plan-an-Event sheet (web-parity write affordance:
 * POST/DELETE /api/forecast/planned-events); web remains the place for
 * what-if exploration.
 */
export default function ForecastScreen() {
  const [planOpen, setPlanOpen] = useState(false);
  const forecast = useQuery({
    queryKey: queryKeys.forecast,
    queryFn: api.forecast.get,
    staleTime: 30 * 60 * 1000,
  });

  // Older servers omit `plannedEvents` — the sheet then manages an empty list.
  const plannedEvents = forecast.data?.plannedEvents ?? [];
  const planButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Plan an event"
      onPress={() => setPlanOpen(true)}
      className="items-center justify-center px-2 active:opacity-70"
      style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
    >
      <Text className="font-sans text-sm font-semibold text-primary">＋ Plan</Text>
    </Pressable>
  );

  const running = useMemo(() => {
    const f = forecast.data;
    if (!f) return [];
    let bal = f.liquidCents;
    return f.weeks.map((w) => {
      const out =
        w.bills.reduce((s, b) => s + b.cents, 0) +
        w.plannedExpenses.reduce((s, e) => s + e.cents, 0) +
        w.goalOutflowCents +
        w.wealthOutflowCents +
        w.discretionaryCents;
      const inn =
        w.income.reduce((s, i) => s + i.cents, 0) +
        w.plannedIncome.reduce((s, i) => s + i.cents, 0);
      bal = bal + inn - out;
      return { week: w, inCents: inn, outCents: out, balanceCents: bal };
    });
  }, [forecast.data]);

  if (forecast.isLoading) {
    return (
      <Screen>
        <Header title="Forecast" />
        <ChartReportSkeleton label="Loading forecast" chartHeight={300} rows={4} />
      </Screen>
    );
  }
  if (forecast.isError || !forecast.data) {
    return (
      <Screen>
        <Header title="Forecast" />
        <ErrorState onRetry={() => void forecast.refetch()} />
      </Screen>
    );
  }

  const planSheet = (
    <PlannedEventSheet isOpen={planOpen} onClose={() => setPlanOpen(false)} events={plannedEvents} />
  );

  const f = forecast.data;
  const lowWeeks = running.filter((r) => r.balanceCents < f.lowBalanceCents);

  return (
    <Screen>
      <Header title="Forecast" right={planButton} />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={forecast.isRefetching}
            onRefresh={() => void forecast.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {!f.hasData ? (
          <EmptyState
            icon="🔮"
            title="Your Forecast Is Still Warming Up"
            body="Give it a few weeks of transactions and Compound projects your cash flow 12 weeks out — automatically, no setup needed."
          />
        ) : (
          <>
            <Card>
              <Text className="font-sans text-xs text-muted-foreground">Liquid cash today</Text>
              <Text className="font-sans text-2xl font-bold text-foreground">
                {formatCurrency(f.liquidCents)}
              </Text>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                {lowWeeks.length === 0
                  ? "No low weeks in the next 12 — steady ahead."
                  : `${lowWeeks.length + f.moreLowWeeks} ${lowWeeks.length + f.moreLowWeeks === 1 ? "week" : "weeks"} could dip below your ${formatCurrency(f.lowBalanceCents, { compact: true })} cushion.`}
              </Text>
              {f.wealthContributions.totalMonthlyCents > 0 ? (
                <Text className="mt-1 font-sans text-xs" style={{ color: colors.success }}>
                  On pace to set aside{" "}
                  {formatCurrency(f.wealthContributions.totalMonthlyCents, { compact: true })}/mo
                  toward your future.
                </Text>
              ) : null}
              {/* Method commitments (web parity) — what the budget method
                  promises leaves the spendable pool monthly. Informational
                  only; absent on older servers. */}
              {f.methodCommitments && f.methodCommitments.items.length > 0 ? (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  Your {f.methodCommitments.methodName} plan commits{" "}
                  {f.methodCommitments.items
                    .map((i) => `${i.label.toLowerCase()} ${formatCurrency(i.monthlyCents, { compact: true })}/mo`)
                    .join(" · ")}
                  .
                </Text>
              ) : null}
            </Card>

            {running.map(({ week, inCents, outCents, balanceCents }) => {
              const low = balanceCents < f.lowBalanceCents;
              const narrative = f.narratives[week.startDate];
              return (
                <Card
                  key={week.startDate}
                  style={{ marginTop: 10, ...(low ? { borderWidth: 1, borderColor: colors.warning } : {}) }}
                >
                  <View className="flex-row items-center justify-between">
                    <Text className="font-sans text-sm font-semibold text-foreground">
                      {week.weekLabel}
                    </Text>
                    {low ? <Badge label="Low Week" variant="warning" /> : null}
                  </View>
                  <View className="mt-2 flex-row justify-between">
                    <Text className="font-sans text-xs" style={{ color: colors.success }}>
                      +{formatCurrency(inCents, { compact: true })} in
                    </Text>
                    <Text className="font-sans text-xs" style={{ color: colors.danger }}>
                      −{formatCurrency(outCents, { compact: true })} out
                    </Text>
                    <Text
                      className="font-sans text-xs font-semibold"
                      style={{ color: low ? colors.warning : colors.foreground }}
                    >
                      ends ~{formatCurrency(balanceCents, { compact: true })}
                    </Text>
                  </View>
                  {week.bills.length > 0 ? (
                    <View className="mt-2 flex-row flex-wrap items-center" style={{ columnGap: 12, rowGap: 4 }}>
                      {week.bills.map((b) => (
                        <View key={b.key} className="flex-row items-center" style={{ gap: 4 }}>
                          <MerchantAvatar logoUrl={b.logoUrl} icon={b.icon} size={16} />
                          <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
                            {b.merchant} {formatCurrency(b.cents, { compact: true })}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                  {narrative ? (
                    <View className="mt-2 rounded-xl px-3 py-2" style={{ backgroundColor: colors.warningSurface }}>
                      <Text className="font-sans text-xs" style={{ color: colors.warning }}>
                        {narrative}
                      </Text>
                    </View>
                  ) : null}
                </Card>
              );
            })}
            <Text className="mt-4 text-center font-sans text-xs text-muted-foreground">
              Projection from your recurring bills, income cadence, planned events, and typical
              weekly spending — explore what-if scenarios on the web app.
            </Text>
          </>
        )}
      </ScrollView>
      {planSheet}
    </Screen>
  );
}

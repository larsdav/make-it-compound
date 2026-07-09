import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { trackEvent } from "@/lib/analytics";
import { maybeRequestReview } from "@/lib/store-review";
import { sharePdf } from "@/lib/share-pdf";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  Badge,
  BudgetProgressBar,
  Button,
  Card,
  ErrorState,
  useToast,
} from "@/components/ui";
import { ChartReportSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";

export default function ReportDetailScreen() {
  const { month } = useLocalSearchParams<{ month: string }>();
  const toast = useToast();
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    trackEvent("report_viewed");
  }, []);

  const report = useQuery({
    queryKey: queryKeys.reports.month(month),
    queryFn: () => api.reports.get(month),
    enabled: Boolean(month),
    staleTime: 60 * 60 * 1000,
  });

  // Emotional peak: the month closed with money SAVED (the green "Saved"
  // stat) — a good moment to (maybe) ask for a store review. All gating
  // (session minimum, 120-day/version cooldowns) lives in lib/store-review.
  const monthSavedCents = report.data?.totalSavedCents;
  useEffect(() => {
    if (typeof monthSavedCents === "number" && monthSavedCents > 0) {
      maybeRequestReview("monthly_report_saved");
    }
  }, [monthSavedCents]);
  // hasPdf gates the share button — older reports predate PDF generation.
  const list = useQuery({
    queryKey: queryKeys.reports.all,
    queryFn: api.reports.list,
    staleTime: 60 * 60 * 1000,
  });
  const hasPdf = list.data?.reports.find((r) => r.month === month)?.hasPdf ?? false;

  const share = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      await sharePdf(api.reports.pdfUrl(month), `compound-report-${month}.pdf`);
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setSharing(false);
    }
  };

  if (report.isLoading) {
    return (
      <Screen>
        <Header title="Report" />
        <ChartReportSkeleton label="Loading report" chartHeight={160} rows={4} />
      </Screen>
    );
  }
  if (report.isError || !report.data) {
    return (
      <Screen>
        <Header title="Report" />
        <ErrorState onRetry={() => void report.refetch()} />
      </Screen>
    );
  }

  const r = report.data;
  const healthDelta =
    r.healthScore !== null && r.prevHealthScore !== null
      ? r.healthScore - r.prevHealthScore
      : null;

  return (
    <Screen>
      <Header title={r.label} />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={report.isRefetching}
            onRefresh={() => void report.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {/* Headline */}
        <Card>
          <Text className="font-sans text-lg font-semibold text-foreground">{r.headline}</Text>
          {r.healthScore !== null ? (
            <View className="mt-2 flex-row items-center gap-2">
              <Badge
                label={`Health score ${r.healthScore}`}
                variant={r.healthScore >= 70 ? "success" : r.healthScore >= 40 ? "warning" : "danger"}
                size="md"
              />
              {healthDelta !== null && healthDelta !== 0 ? (
                <Text
                  className="font-sans text-xs font-medium"
                  style={{ color: healthDelta > 0 ? colors.success : colors.danger }}
                >
                  {healthDelta > 0 ? "↑" : "↓"} {Math.abs(healthDelta)} vs last month
                </Text>
              ) : null}
            </View>
          ) : null}
        </Card>

        {/* Money in / out / saved */}
        <View className="mt-3 flex-row gap-3">
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">In</Text>
            <Text className="font-sans text-base font-bold" style={{ color: colors.success }}>
              {formatCurrency(r.totalIncomeCents, { compact: true })}
            </Text>
          </Card>
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">Out</Text>
            <Text className="font-sans text-base font-bold" style={{ color: colors.danger }}>
              {formatCurrency(r.totalSpentCents, { compact: true })}
            </Text>
          </Card>
          <Card style={{ flex: 1 }}>
            <Text className="font-sans text-xs text-muted-foreground">Saved</Text>
            <Text
              className="font-sans text-base font-bold"
              style={{ color: r.totalSavedCents >= 0 ? colors.success : colors.danger }}
            >
              {formatCurrency(r.totalSavedCents, { compact: true })}
            </Text>
          </Card>
        </View>

        {r.safeToSpendCents !== null ? (
          <Card style={{ marginTop: 12 }}>
            <Text className="font-sans text-xs text-muted-foreground">
              Safe to spend this month
            </Text>
            <Text className="font-sans text-xl font-bold text-foreground">
              {formatCurrency(r.safeToSpendCents)}
            </Text>
          </Card>
        ) : null}

        {/* Method framing (web parity) — names the budget method the report
            was generated under, in its own terms. Absent on legacy reports
            and older servers (optional wire fields). */}
        {r.methodSummary ? (
          <Card style={{ marginTop: 12, backgroundColor: colors.muted }}>
            <Text className="font-sans text-xs text-muted-foreground">
              {r.methodName ? (
                <Text className="font-semibold text-foreground">{r.methodName} · </Text>
              ) : null}
              {r.methodSummary}
            </Text>
          </Card>
        ) : null}

        {/* Biggest win */}
        {r.biggestWin ? (
          <Card style={{ marginTop: 12, backgroundColor: colors.muted }}>
            <Text className="font-sans text-sm font-semibold text-foreground">
              🎉 {r.biggestWin.title}
            </Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              {r.biggestWin.narrative}
            </Text>
          </Card>
        ) : null}

        {/* Top categories */}
        {r.topCategories.length > 0 ? (
          <>
            <Text className="mb-2 mt-5 font-sans text-base font-semibold text-foreground">
              Top categories
            </Text>
            <Card>
              {r.topCategories.map((c, i) => {
                // Budget comparison (progress bar + "$X of $Y") only for CLASSIC
                // users with a real category budget. Method users (PYF/zero-based/
                // envelope/…) have no per-category budgets — showing "$X of $0" +
                // a full/broken bar is wrong (matches the web + email + PDF rule).
                // showBudgetComparison is optional → older servers => treat true.
                const showBudget = (r.showBudgetComparison ?? true) && c.budgetedCents > 0;
                return (
                  <View key={c.name} className={i > 0 ? "mt-4" : ""}>
                    <View className="flex-row items-center justify-between">
                      <Text className="flex-1 pr-2 font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                        {c.name}
                      </Text>
                      <Text className="font-sans text-xs text-muted-foreground">
                        {showBudget
                          ? `${formatCurrency(c.spentCents, { compact: true })} of ${formatCurrency(c.budgetedCents, { compact: true })}`
                          : formatCurrency(c.spentCents, { compact: true })}
                      </Text>
                    </View>
                    {showBudget ? (
                      <View className="mt-1.5">
                        <BudgetProgressBar spentCents={c.spentCents} budgetedCents={c.budgetedCents} />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </Card>
          </>
        ) : null}

        {/* Goal progress */}
        {r.goalProgress.length > 0 ? (
          <>
            <Text className="mb-2 mt-5 font-sans text-base font-semibold text-foreground">
              Goals
            </Text>
            <Card>
              {r.goalProgress.map((g, i) => (
                <View key={g.title} className={i > 0 ? "mt-4" : ""}>
                  <View className="flex-row items-center justify-between">
                    <Text className="flex-1 pr-2 font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                      {g.title}
                    </Text>
                    <Text className="font-sans text-xs text-muted-foreground">{g.percent}%</Text>
                  </View>
                  <View className="mt-1.5">
                    <BudgetProgressBar spentCents={g.currentCents} budgetedCents={g.targetCents} />
                  </View>
                </View>
              ))}
            </Card>
          </>
        ) : null}

        {/* Coach insight */}
        {r.coachInsight ? (
          <Card style={{ marginTop: 12 }}>
            <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
              From your coach
            </Text>
            <Text className="mt-1 font-sans text-sm text-foreground">{r.coachInsight}</Text>
          </Card>
        ) : null}

        {/* Next month preview */}
        <Card style={{ marginTop: 12 }}>
          <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
            Looking ahead
          </Text>
          <Text className="mt-1 font-sans text-sm text-foreground">{r.nextMonthPreview}</Text>
        </Card>

        {hasPdf ? (
          <View className="mt-5">
            <Button variant="secondary" onPress={() => void share()} loading={sharing}>
              Share PDF
            </Button>
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

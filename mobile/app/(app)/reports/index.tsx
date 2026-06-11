import { Pressable, RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import type { MonthlyReportListItem } from "@compound/shared";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Badge, Card, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { colors } from "@/constants/colors";

function ReportRow({ report, onPress }: { report: MonthlyReportListItem; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="active:opacity-70">
      <Card style={{ marginBottom: 12 }}>
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-base font-semibold text-foreground">{report.label}</Text>
          {report.healthScore !== null ? (
            <Badge
              label={`Health ${report.healthScore}`}
              variant={report.healthScore >= 70 ? "success" : report.healthScore >= 40 ? "warning" : "danger"}
            />
          ) : null}
        </View>
        <Text className="mt-1 font-sans text-sm text-muted-foreground" numberOfLines={2}>
          {report.headline}
        </Text>
        <View className="mt-3 flex-row justify-between">
          <View>
            <Text className="font-sans text-xs text-muted-foreground">In</Text>
            <Text className="font-sans text-sm font-medium" style={{ color: colors.success }}>
              {formatCurrency(report.totalIncomeCents, { compact: true })}
            </Text>
          </View>
          <View>
            <Text className="font-sans text-xs text-muted-foreground">Out</Text>
            <Text className="font-sans text-sm font-medium" style={{ color: colors.danger }}>
              {formatCurrency(report.totalSpentCents, { compact: true })}
            </Text>
          </View>
          <View>
            <Text className="font-sans text-xs text-muted-foreground">Saved</Text>
            <Text
              className="font-sans text-sm font-medium"
              style={{ color: report.totalSavedCents >= 0 ? colors.success : colors.danger }}
            >
              {formatCurrency(report.totalSavedCents, { compact: true })}
            </Text>
          </View>
        </View>
      </Card>
    </Pressable>
  );
}

export default function ReportsScreen() {
  const router = useRouter();
  const reports = useQuery({
    queryKey: queryKeys.reports.all,
    queryFn: api.reports.list,
    staleTime: 60 * 60 * 1000,
  });

  if (reports.isLoading) {
    return (
      <Screen>
        <Header title="Monthly reports" />
        <View className="gap-3 px-4 pt-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} width="100%" height={130} borderRadius={16} />
          ))}
        </View>
      </Screen>
    );
  }
  if (reports.isError) {
    return (
      <Screen>
        <Header title="Monthly reports" />
        <ErrorState onRetry={() => void reports.refetch()} />
      </Screen>
    );
  }

  const rows = reports.data?.reports ?? [];

  return (
    <Screen>
      <Header title="Monthly reports" />
      <FlashList
        data={rows}
        keyExtractor={(r) => r.month}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={reports.isRefetching}
            onRefresh={() => void reports.refetch()}
            tintColor={colors.primary}
          />
        }
        ListEmptyComponent={
          <EmptyState
            icon="📊"
            title="No reports yet"
            body="Your first monthly report lands at the start of next month — Compound writes one automatically when a full month of data is in."
          />
        }
        renderItem={({ item }) => (
          <ReportRow report={item} onPress={() => router.push(`/(app)/reports/${item.month}`)} />
        )}
      />
    </Screen>
  );
}

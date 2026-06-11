import { RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import type { RecurringMerchantResponse } from "@compound/shared";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Badge, Card, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { colors } from "@/constants/colors";

/** Cadence label matching the web: frequencyDays wins when set. */
function frequencyLabel(months: number, days?: number | null): string {
  if (days && days > 0) {
    if (days === 7) return "Weekly";
    if (days === 14) return "Biweekly";
    if (days === 15) return "Twice a month";
    return `Every ${days} days`;
  }
  if (months <= 1) return "Monthly";
  if (months === 3) return "Quarterly";
  if (months === 12) return "Yearly";
  return `Every ${months} months`;
}

function MerchantRow({ merchant }: { merchant: RecurringMerchantResponse }) {
  return (
    <Card style={{ marginBottom: 10 }}>
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-2">
          <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
            {merchant.display}
          </Text>
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
            {frequencyLabel(merchant.frequencyMonths, merchant.frequencyDays)} · around the {merchant.typicalDay}
            {merchant.typicalDay === 1 ? "st" : merchant.typicalDay === 2 ? "nd" : merchant.typicalDay === 3 ? "rd" : "th"}
            {merchant.category ? ` · ${merchant.category}` : ""}
          </Text>
        </View>
        <View className="items-end">
          <Text className="font-sans text-base font-bold text-foreground">
            {formatCurrency(merchant.monthlyCents)}
          </Text>
          <Text className="font-sans text-[11px] text-muted-foreground">/mo</Text>
        </View>
      </View>
      {(merchant.priceChange || merchant.stale) ? (
        <View className="mt-2 flex-row gap-1.5">
          {merchant.priceChange ? (
            <Badge
              label={`${merchant.priceChange.pctDelta > 0 ? "↑" : "↓"} ${formatCurrency(merchant.priceChange.fromCents, { compact: true })} → ${formatCurrency(merchant.priceChange.toCents, { compact: true })}`}
              variant={merchant.priceChange.pctDelta > 0 ? "danger" : "success"}
            />
          ) : null}
          {merchant.stale ? <Badge label="Possibly cancelled" variant="default" /> : null}
        </View>
      ) : null}
    </Card>
  );
}

export default function SubscriptionsScreen() {
  const recurring = useQuery({
    queryKey: queryKeys.recurring,
    queryFn: api.insights.recurring,
    staleTime: 60 * 60 * 1000,
  });

  if (recurring.isLoading) {
    return (
      <Screen>
        <Header title="Subscriptions" />
        <View className="gap-3 px-4 pt-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} width="100%" height={84} borderRadius={16} />
          ))}
        </View>
      </Screen>
    );
  }
  if (recurring.isError) {
    return (
      <Screen>
        <Header title="Subscriptions" />
        <ErrorState onRetry={() => void recurring.refetch()} />
      </Screen>
    );
  }

  const merchants = recurring.data?.merchants ?? [];
  const active = merchants.filter((m) => !m.stale);
  const monthlyTotal = active.reduce(
    (s, m) => s + Math.round(m.monthlyCents / Math.max(1, m.frequencyMonths)),
    0,
  );

  return (
    <Screen>
      <Header title="Subscriptions" />
      <FlashList
        data={merchants}
        keyExtractor={(m) => m.key}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={recurring.isRefetching}
            onRefresh={() => void recurring.refetch()}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          merchants.length > 0 ? (
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-xs text-muted-foreground">
                Recurring spend (normalized monthly)
              </Text>
              <Text className="font-sans text-2xl font-bold text-foreground">
                {formatCurrency(monthlyTotal)}
              </Text>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                {active.length} active recurring {active.length === 1 ? "merchant" : "merchants"}
              </Text>
            </Card>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            icon="🔁"
            title="No recurring merchants found"
            body="Once a merchant charges you on a regular rhythm, it shows up here — with an alert if the price ever changes."
          />
        }
        renderItem={({ item }) => <MerchantRow merchant={item} />}
      />
    </Screen>
  );
}

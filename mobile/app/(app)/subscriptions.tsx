import { useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { RecurringMerchantResponse } from "@compound/shared";
import { formatCurrency, ordinal } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { RecurringOverrideSheet } from "@/components/RecurringOverrideSheet";
import { Badge, Button, Card, EmptyState, ErrorState, useToast } from "@/components/ui";
import { MerchantAvatar } from "@/components/ui/MerchantAvatar";
import { CardListSkeleton } from "@/components/skeletons";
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

/** Monthly-equivalent cost. Wire `monthlyCents` is already pro-rated for
 *  sub-monthly cadences but is the PER-CHARGE amount for monthly+ bills —
 *  divide by frequencyMonths so a $120 quarterly sub reads $40/mo, matching
 *  the web page's recurringMonthlyEquivalentCents. */
function monthlyEquivalentCents(merchant: RecurringMerchantResponse): number {
  return Math.round(merchant.monthlyCents / Math.max(1, merchant.frequencyMonths));
}

function MerchantRow({
  merchant,
  onPress,
}: {
  merchant: RecurringMerchantResponse;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Correct ${merchant.display}`}
      onPress={onPress}
      className="active:opacity-70"
    >
    <Card style={{ marginBottom: 10 }}>
      <View className="flex-row items-center justify-between">
        <View className="flex-1 flex-row items-center gap-2 pr-2">
          <MerchantAvatar logoUrl={merchant.logoUrl} icon="🔄" size={36} />
          <View className="flex-1">
            <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
              {merchant.display}
            </Text>
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              {frequencyLabel(merchant.frequencyMonths, merchant.frequencyDays)} · around the {ordinal(merchant.typicalDay)}
              {merchant.category ? ` · ${merchant.category}` : ""}
            </Text>
          </View>
        </View>
        <View className="items-end">
          <Text className="font-sans text-base font-bold text-foreground">
            {formatCurrency(monthlyEquivalentCents(merchant))}
          </Text>
          <Text className="font-sans text-[11px] text-muted-foreground">/mo</Text>
        </View>
      </View>
      {(merchant.priceChange || merchant.stale || merchant.planAheadCovered !== undefined) ? (
        <View className="mt-2 flex-row gap-1.5">
          {merchant.priceChange ? (
            <Badge
              label={`${merchant.priceChange.pctDelta > 0 ? "↑" : "↓"} ${formatCurrency(merchant.priceChange.fromCents, { compact: true })} → ${formatCurrency(merchant.priceChange.toCents, { compact: true })}`}
              variant={merchant.priceChange.pctDelta > 0 ? "danger" : "success"}
            />
          ) : null}
          {merchant.stale ? <Badge label="Possibly Cancelled" variant="default" /> : null}
          {/* Plan-ahead coverage chip (web subscriptions-page mirror) —
              server sends planAheadCovered only for a completed plan_ahead
              setup and only on non-stale rows; "Not in plan" = the charge
              comes out of day-to-day spending. */}
          {merchant.planAheadCovered === true ? (
            <Badge label="In your plan" variant="success" />
          ) : null}
          {merchant.planAheadCovered === false ? (
            <Badge label="Not in Plan" variant="warning" />
          ) : null}
        </View>
      ) : null}
    </Card>
    </Pressable>
  );
}

export default function SubscriptionsScreen() {
  const toast = useToast();
  const recurring = useQuery({
    queryKey: queryKeys.recurring,
    queryFn: api.insights.recurring,
    staleTime: 60 * 60 * 1000,
  });

  // Tap a row to correct it (pin frequency / "this isn't a bill").
  const [overrideTarget, setOverrideTarget] = useState<RecurringMerchantResponse | null>(null);
  const [lastExcluded, setLastExcluded] = useState<string | null>(null);

  const undoExclude = useMutation({
    mutationFn: (merchant: string) =>
      api.recurring.setOverride({ merchantKey: merchant, op: "clear" }),
    onSuccess: () => {
      setLastExcluded(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.recurring });
      void queryClient.invalidateQueries({ queryKey: queryKeys.bills });
      void queryClient.invalidateQueries({ queryKey: queryKeys.forecast });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (recurring.isLoading) {
    return (
      <Screen>
        <Header title="Subscriptions" />
        <CardListSkeleton label="Loading subscriptions" rows={4} headerLine />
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
  const monthlyTotal = active.reduce((s, m) => s + monthlyEquivalentCents(m), 0);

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
          merchants.length > 0 || lastExcluded ? (
            <View>
              {lastExcluded ? (
                <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={2}>
                      {lastExcluded} marked as not recurring.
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
              {merchants.length > 0 ? (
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
              ) : null}
            </View>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            icon="🔁"
            title="No Recurring Merchants Found"
            body="Once a merchant charges you on a regular rhythm, it shows up here — with an alert if the price ever changes."
          />
        }
        renderItem={({ item }) => (
          <MerchantRow merchant={item} onPress={() => setOverrideTarget(item)} />
        )}
      />

      <RecurringOverrideSheet
        isOpen={overrideTarget !== null}
        onClose={() => setOverrideTarget(null)}
        merchant={overrideTarget?.display ?? null}
        frequencyMonths={overrideTarget?.frequencyMonths}
        frequencyDays={overrideTarget?.frequencyDays}
        stale={overrideTarget?.stale ?? false}
        onExcluded={(merchant) => setLastExcluded(merchant)}
      />
    </Screen>
  );
}

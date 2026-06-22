import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "../../lib/api";
import { queryKeys } from "../../constants/queryKeys";
import { queryClient } from "../../lib/queryClient";
import { trackEvent } from "../../lib/analytics";
import { messageForError } from "../../lib/errors/messages";
import { BottomSheet, Card, ProgressArc, SkeletonRow, useToast } from "../ui";
import { BucketTransactionsSheet } from "../BucketTransactionsSheet";
import { colors, methodColors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

function paceColor(spent: number, budget: number): string {
  if (budget <= 0) return colors.muted;
  const ratio = spent / budget;
  if (ratio > 1) return methodColors.paceOver;
  if (ratio >= 0.8) return methodColors.paceWarn;
  return methodColors.paceOk;
}

/**
 * Zero-based dashboard section (mobile mirror of
 * components/dashboard/zero-based/ZeroBasedDashboard.tsx): income-received
 * ring, grouped budget-vs-actual bars, and the "Needs a category" queue —
 * transactions the AI pass couldn't confidently place (< 0.7); tapping one
 * opens the category picker → POST /api/zero-based/mappings (manual wins).
 */
export function ZeroBasedSection() {
  const toast = useToast();
  const [mappingTxnId, setMappingTxnId] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: string; name: string; spent: number } | null>(null);

  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.zeroBasedSummary,
    // The first read runs the lazy AI mapping pass server-side (can take a
    // couple seconds) — fine off the critical path of this section.
    queryFn: () => api.budgetMethod.zeroBased.summary(),
    staleTime: 5 * 60 * 1000,
  });

  const assign = useMutation({
    mutationFn: ({ transactionId, categoryId }: { transactionId: string; categoryId: string }) =>
      api.budgetMethod.zeroBased.mapTransaction(transactionId, categoryId),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized", { method: "zero_based" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.zeroBasedSummary });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setMappingTxnId(null),
  });

  const data = summary.data;
  const groups = useMemo(() => {
    const map = new Map<string, NonNullable<typeof data>["categories"]>();
    for (const c of data?.categories ?? []) {
      const list = map.get(c.group) ?? [];
      list.push(c);
      map.set(c.group, list);
    }
    return [...map.entries()];
  }, [data]);

  if (summary.isError) {
    return (
      <View className="mt-5 px-4">
        <Card>
          <Text className="font-sans text-sm text-muted-foreground">
            Couldn&apos;t load your budget right now.{" "}
            <Text className="font-semibold text-primary" onPress={() => void summary.refetch()}>
              Try again
            </Text>
          </Text>
        </Card>
      </View>
    );
  }

  if (!data) {
    return (
      <View className="mt-5 px-4">
        <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</Card>
      </View>
    );
  }

  const expected = data.monthlyIncomeCents ?? data.incomeAssignedCents;
  const incomePct = expected > 0 ? Math.min(100, Math.round((data.incomeReceivedCents / expected) * 100)) : 0;
  const mappingTxn = data.unmapped.find((t) => t.id === mappingTxnId) ?? null;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">Your budget</Text>
      <Card>
        {/* Income progress */}
        <View className="flex-row items-center gap-4">
          <ProgressArc percent={incomePct} size={84} strokeWidth={8} color={methodColors.paceOk}>
            <Text className="font-sans text-base font-bold text-foreground">{incomePct}%</Text>
          </ProgressArc>
          <View className="flex-1">
            <Text className="font-sans text-sm font-bold text-foreground">Income this month</Text>
            <Text className="mt-1 font-sans text-xs text-muted-foreground">
              <Text className="font-bold text-foreground">
                {formatCurrency(data.incomeReceivedCents, { compact: true })}
              </Text>{" "}
              received of {formatCurrency(expected, { compact: true })} expected · every dollar
              assigned across {data.categories.length} categories
            </Text>
          </View>
        </View>

        {/* Category list, grouped */}
        <View className="mt-4 gap-4">
          {groups.map(([group, cats]) => (
            <View key={group}>
              <Text className="mb-1.5 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
                {group}
              </Text>
              {cats.map((c) => {
                const pct = c.budgetCents > 0 ? Math.min(100, Math.round((c.spentCents / c.budgetCents) * 100)) : 0;
                return (
                  <Pressable
                    key={c.id}
                    accessibilityRole="button"
                    accessibilityLabel={`See transactions in ${c.name}`}
                    onPress={() => setDrill({ id: c.id, name: c.name, spent: c.spentCents })}
                    className="mb-2 active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET }}
                  >
                    <View className="flex-row items-center justify-between">
                      <View className="flex-1 flex-row items-center gap-1.5">
                        <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                          {c.name}
                        </Text>
                        {c.linkedTarget ? (
                          <Text
                            className="font-sans text-[11px] font-semibold"
                            style={{ color: colors.primary }}
                            numberOfLines={1}
                          >
                            → {c.linkedTarget.name}
                          </Text>
                        ) : null}
                      </View>
                      <Text className="font-sans text-xs text-muted-foreground">
                        <Text
                          className="font-bold"
                          style={{ color: c.remainingCents < 0 ? colors.danger : colors.foreground }}
                        >
                          {formatCurrency(c.spentCents, { compact: true })}
                        </Text>{" "}
                        of {formatCurrency(c.budgetCents, { compact: true })} ·{" "}
                        {c.remainingCents >= 0
                          ? `${formatCurrency(c.remainingCents, { compact: true })} left`
                          : `${formatCurrency(Math.abs(c.remainingCents), { compact: true })} over`}
                      </Text>
                    </View>
                    <View className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                      <View
                        className="h-full rounded-full"
                        style={{ width: `${Math.max(2, pct)}%`, backgroundColor: paceColor(c.spentCents, c.budgetCents) }}
                      />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>

        {/* Unmapped queue */}
        {data.unmapped.length > 0 ? (
          <View className="mt-4 rounded-2xl p-3" style={{ backgroundColor: colors.muted }}>
            <Text className="mb-1 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Needs a category ({data.unmapped.length})
            </Text>
            {data.unmapped.slice(0, 8).map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                accessibilityLabel={`Pick a category for ${t.merchant}`}
                onPress={() => setMappingTxnId(t.id)}
                className="flex-row items-center gap-2 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                  {t.merchant}
                  <Text className="text-xs text-muted-foreground"> · {t.date}</Text>
                </Text>
                <Text className="font-sans text-sm font-semibold text-foreground">
                  {formatCurrency(t.amountCents, { compact: true })}
                </Text>
                <Text className="font-sans text-sm font-semibold text-primary">Pick</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </Card>

      {/* Category picker for an unmapped transaction */}
      <BottomSheet isOpen={mappingTxn !== null} onClose={() => setMappingTxnId(null)}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
          <Text className="mb-1 px-1 font-sans text-base font-bold text-foreground" numberOfLines={1}>
            {mappingTxn?.merchant}
          </Text>
          <Text className="mb-3 px-1 font-sans text-xs text-muted-foreground">
            Pick the category this belongs to
          </Text>
          {groups.map(([group, cats]) => (
            <View key={group} className="mb-2">
              <Text className="mb-1 px-1 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
                {group}
              </Text>
              {cats.map((c) => (
                <Pressable
                  key={c.id}
                  accessibilityRole="button"
                  disabled={assign.isPending}
                  onPress={() =>
                    mappingTxn && assign.mutate({ transactionId: mappingTxn.id, categoryId: c.id })
                  }
                  className="flex-row items-center justify-between rounded-xl px-2 active:bg-muted"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-base text-foreground">{c.name}</Text>
                  <Text className="font-sans text-xs text-muted-foreground">
                    {formatCurrency(c.remainingCents, { compact: true })} left
                  </Text>
                </Pressable>
              ))}
            </View>
          ))}
        </ScrollView>
      </BottomSheet>

      <BucketTransactionsSheet
        bucketId={drill?.id ?? null}
        fallbackName={drill?.name}
        fallbackSpentCents={drill?.spent}
        onClose={() => setDrill(null)}
      />
    </View>
  );
}

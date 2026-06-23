import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api, ApiError } from "../../lib/api";
import { queryKeys } from "../../constants/queryKeys";
import { queryClient } from "../../lib/queryClient";
import { trackEvent } from "../../lib/analytics";
import { messageForError } from "../../lib/errors/messages";
import { BottomSheet, Card, SkeletonRow, useToast } from "../ui";
import { BucketTransactionsSheet } from "../BucketTransactionsSheet";
import { colors, methodColors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

function paceColor(spent: number, available: number): string {
  if (available <= 0) return methodColors.paceOver;
  const ratio = spent / available;
  if (ratio > 1) return methodColors.paceOver;
  if (ratio >= 0.8) return methodColors.paceWarn;
  return methodColors.paceOk;
}

/**
 * Envelope dashboard section (mobile mirror of
 * components/dashboard/envelope/EnvelopeDashboard.tsx): month rollup line,
 * per-envelope spend-down bars against funded + carry with the carry chip
 * (green surplus / red deficit — strict semantics, negative carries roll
 * forward), and the "Needs an envelope" queue → POST /api/envelope/mappings
 * (manual wins). The summary GET is also the lazy month-roll trigger.
 */
export function EnvelopeSection() {
  const toast = useToast();
  const [mappingTxnId, setMappingTxnId] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: string; name: string; spent: number } | null>(null);

  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.envelopeSummary,
    // The first read of the month materializes the carry snapshots and runs
    // the lazy AI mapping pass server-side — fine off the critical path.
    queryFn: () => api.budgetMethod.envelope.summary(),
    staleTime: 5 * 60 * 1000,
  });

  const assign = useMutation({
    mutationFn: ({ transactionId, envelopeId }: { transactionId: string; envelopeId: string }) =>
      api.budgetMethod.envelope.mapTransaction(transactionId, envelopeId),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized", { method: "envelope" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.envelopeSummary });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setMappingTxnId(null),
  });

  const data = summary.data;

  // A 404 means the cached budget method is stale (a web/coach method change,
  // or a partner whose owner switched away from envelope) — re-resolve the
  // method so this section unmounts instead of showing a retry that re-404s.
  const summaryError = summary.error;
  useEffect(() => {
    if (summaryError instanceof ApiError && summaryError.status === 404) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
    }
  }, [summaryError]);

  if (summary.isError) {
    return (
      <View className="mt-5 px-4">
        <Card>
          <Text className="font-sans text-sm text-muted-foreground">
            Couldn&apos;t load your envelopes right now.{" "}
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

  const totalAvailable = data.envelopes.reduce((s, e) => s + e.availableCents, 0);
  const totalRemaining = data.envelopes.reduce((s, e) => s + e.remainingCents, 0);
  const mappingTxn = data.unmapped.find((t) => t.id === mappingTxnId) ?? null;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">Your envelopes</Text>
      <Card>
        {/* Month rollup */}
        <Text className="font-sans text-sm font-bold text-foreground">This month</Text>
        <Text className="mt-1 font-sans text-xs text-muted-foreground">
          <Text
            className="font-bold"
            style={{ color: totalRemaining < 0 ? colors.danger : colors.foreground }}
          >
            {formatCurrency(totalRemaining, { compact: true })}
          </Text>{" "}
          left across {data.envelopes.length} envelopes ·{" "}
          {formatCurrency(totalAvailable, { compact: true })} available
          ({formatCurrency(data.fundedTotalCents, { compact: true })} funded
          {totalAvailable !== data.fundedTotalCents ? " + carry" : ""})
        </Text>

        {/* Envelope rows */}
        <View className="mt-4 gap-3">
          {data.envelopes.map((e) => {
            const pct = e.availableCents > 0
              ? Math.min(100, Math.round((e.spentCents / e.availableCents) * 100))
              : 100;
            return (
              <Pressable
                key={e.id}
                accessibilityRole="button"
                accessibilityLabel={`See transactions in ${e.name}`}
                onPress={() => setDrill({ id: e.id, name: e.name, spent: e.spentCents })}
                className="active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <View className="flex-row items-center justify-between">
                  <View className="flex-1 flex-row items-center gap-1.5">
                    <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                      {e.name}
                    </Text>
                    {e.carryInCents !== 0 ? (
                      <Text
                        className="font-sans text-[11px] font-semibold"
                        style={{ color: e.carryInCents > 0 ? colors.success : colors.danger }}
                      >
                        {e.carryInCents > 0 ? "+" : "−"}
                        {formatCurrency(Math.abs(e.carryInCents), { compact: true })} carried
                      </Text>
                    ) : null}
                    {e.linkedTarget ? (
                      <Text
                        className="font-sans text-[11px] font-semibold"
                        style={{ color: colors.primary }}
                        numberOfLines={1}
                      >
                        → {e.linkedTarget.name}
                      </Text>
                    ) : null}
                  </View>
                  <Text className="font-sans text-xs text-muted-foreground">
                    <Text
                      className="font-bold"
                      style={{ color: e.remainingCents < 0 ? colors.danger : colors.foreground }}
                    >
                      {formatCurrency(e.spentCents, { compact: true })}
                    </Text>{" "}
                    of {formatCurrency(e.availableCents, { compact: true })} ·{" "}
                    {e.remainingCents >= 0
                      ? `${formatCurrency(e.remainingCents, { compact: true })} left`
                      : `${formatCurrency(Math.abs(e.remainingCents), { compact: true })} over`}
                  </Text>
                </View>
                <View className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                  <View
                    className="h-full rounded-full"
                    style={{ width: `${Math.max(2, pct)}%`, backgroundColor: paceColor(e.spentCents, e.availableCents) }}
                  />
                </View>
              </Pressable>
            );
          })}
        </View>

        {/* Unmapped queue */}
        {data.unmapped.length > 0 ? (
          <View className="mt-4 rounded-2xl p-3" style={{ backgroundColor: colors.muted }}>
            <Text className="mb-1 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Needs an envelope ({data.unmapped.length})
            </Text>
            {data.unmapped.slice(0, 8).map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                accessibilityLabel={`Pick an envelope for ${t.merchant}`}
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

      {/* Envelope picker for an unmapped transaction */}
      <BottomSheet isOpen={mappingTxn !== null} onClose={() => setMappingTxnId(null)}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
          <Text className="mb-1 px-1 font-sans text-base font-bold text-foreground" numberOfLines={1}>
            {mappingTxn?.merchant}
          </Text>
          <Text className="mb-3 px-1 font-sans text-xs text-muted-foreground">
            Pick the envelope this belongs to
          </Text>
          {data.envelopes.map((e) => (
            <Pressable
              key={e.id}
              accessibilityRole="button"
              disabled={assign.isPending}
              onPress={() =>
                mappingTxn && assign.mutate({ transactionId: mappingTxn.id, envelopeId: e.id })
              }
              className="flex-row items-center justify-between rounded-xl px-2 active:bg-muted"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-base text-foreground">{e.name}</Text>
              <Text className="font-sans text-xs text-muted-foreground">
                {formatCurrency(e.remainingCents, { compact: true })} left
              </Text>
            </Pressable>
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

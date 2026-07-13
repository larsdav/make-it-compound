import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "../../lib/api";
import { queryKeys } from "../../constants/queryKeys";
import { queryClient } from "../../lib/queryClient";
import { trackEvent } from "../../lib/analytics";
import { messageForError } from "../../lib/errors/messages";
import { Badge, BottomSheet, Card, SkeletonRow, useToast } from "../ui";
import { BucketTransactionsSheet } from "../BucketTransactionsSheet";
import { FeedFooter, collapseFeed } from "./FeedFooter";
import { colors, customRampColors, methodColors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

/**
 * Custom (coach-defined) dashboard section (mobile mirror of
 * components/dashboard/custom/CustomDashboard.tsx): snapshot buckets with
 * target-vs-actual bars (colors via the design-system ramp map — the wire
 * sends the ramp KEY, never hex), the unallocated line, the Gap-11 snapshot-
 * divergence banner (informational, never blocking), and recent transactions
 * with their bucket pill; tapping a row reassigns via POST
 * /api/custom/mappings (manual wins over AI).
 */
export function CustomSection() {
  const toast = useToast();
  const [reassignTxnId, setReassignTxnId] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: string; name: string; spent: number } | null>(null);
  const [feedExpanded, setFeedExpanded] = useState(false);

  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.customSummary,
    queryFn: () => api.budgetMethod.custom.summary(),
    staleTime: 5 * 60 * 1000,
  });

  const assign = useMutation({
    mutationFn: ({ transactionId, bucketId }: { transactionId: string; bucketId: string }) =>
      api.budgetMethod.custom.mapTransaction(transactionId, bucketId),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized", { method: "custom" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.customSummary });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setReassignTxnId(null),
  });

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

  const data = summary.data;
  if (!data) {
    return (
      <View className="mt-5 px-4">
        <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</Card>
      </View>
    );
  }

  const visibleBuckets = data.buckets.filter((b) => !b.archived);
  const bucketById = new Map(data.buckets.map((b) => [b.bucketId, b]));
  const reassignTxn = data.transactions.find((t) => t.id === reassignTxnId) ?? null;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">
        {data.templateName}
      </Text>

      {/* Gap 11: snapshot divergence — informational only, never blocks. */}
      {(data.staleBucketCount ?? 0) > 0 ? (
        <View className="mb-2 rounded-2xl p-3" style={{ backgroundColor: colors.warningSurface }}>
          <Text className="font-sans text-xs text-foreground">
            Your coach has updated their framework since your setup —{" "}
            {data.staleBucketCount} of your buckets no longer match the live template. Everything
            still works; ask your coach about updating your plan.
          </Text>
        </View>
      ) : null}

      <Card>
        {visibleBuckets.map((b) => {
          const over = b.targetCents !== null && b.actualCents > b.targetCents;
          const pct =
            b.targetCents !== null && b.targetCents > 0
              ? Math.min(100, Math.round((b.actualCents / b.targetCents) * 100))
              : 0;
          const accent = customRampColors[b.colorRamp];
          return (
            <Pressable
              key={b.bucketId}
              accessibilityRole="button"
              accessibilityLabel={`See transactions in ${b.name}`}
              onPress={() => setDrill({ id: b.bucketId, name: b.name, spent: b.actualCents })}
              className="mb-3 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <View className="flex-row items-center gap-2">
                <View className="rounded-full" style={{ width: 10, height: 10, backgroundColor: accent }} />
                <Text className="flex-1 font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                  {b.name}
                </Text>
                <Text className="font-sans text-xs text-muted-foreground">
                  <Text className="font-bold" style={{ color: over ? colors.danger : colors.foreground }}>
                    {formatCurrency(b.actualCents, { compact: true })}
                  </Text>
                  {b.targetCents !== null
                    ? ` of ${formatCurrency(b.targetCents, { compact: true })}`
                    : ` · ${b.txnCount} ${b.txnCount === 1 ? "transaction" : "transactions"}`}
                </Text>
              </View>
              {b.targetCents !== null ? (
                <View className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                  <View
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(2, pct)}%`,
                      backgroundColor: over ? methodColors.paceOver : accent,
                    }}
                  />
                </View>
              ) : null}
            </Pressable>
          );
        })}

        {data.unallocatedCents !== null ? (
          <Text className="font-sans text-xs text-muted-foreground">
            {data.unallocatedCents >= 0
              ? `${formatCurrency(data.unallocatedCents, { compact: true })} of income unallocated`
              : `Targets exceed income by ${formatCurrency(Math.abs(data.unallocatedCents), { compact: true })}`}
          </Text>
        ) : null}

        {/* Recent transactions with bucket pills */}
        {data.transactions.length > 0 ? (
          <View className="mt-3 border-t border-border pt-3">
            <Text className="mb-1 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Recent spending
            </Text>
            {collapseFeed(data.transactions, feedExpanded).map((t) => {
              const bucket = t.bucketId ? bucketById.get(t.bucketId) : undefined;
              return (
                <Pressable
                  key={t.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Change bucket for ${t.merchant}`}
                  onPress={() => setReassignTxnId(t.id)}
                  className="flex-row items-center gap-2 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                    {t.merchant}
                  </Text>
                  <Text className="font-sans text-sm font-semibold text-foreground">
                    {formatCurrency(t.amountCents, { compact: true })}
                  </Text>
                  {bucket ? (
                    <View
                      className="rounded-full px-2 py-0.5"
                      style={{ backgroundColor: customRampColors[bucket.colorRamp] }}
                    >
                      <Text className="font-sans text-[10px] font-bold" style={{ color: colors.onPrimary }}>
                        {bucket.name}
                        {t.source === "ai" ? " · AI" : ""}
                      </Text>
                    </View>
                  ) : (
                    <Badge label="Pick Bucket" variant="warning" />
                  )}
                </Pressable>
              );
            })}
            <FeedFooter
              total={data.transactions.length}
              shownCount={collapseFeed(data.transactions, feedExpanded).length}
              expanded={feedExpanded}
              onToggle={() => setFeedExpanded((e) => !e)}
            />
          </View>
        ) : null}
      </Card>

      {/* Bucket picker for a transaction */}
      <BottomSheet isOpen={reassignTxn !== null} onClose={() => setReassignTxnId(null)}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
          <Text className="mb-1 px-1 font-sans text-base font-bold text-foreground" numberOfLines={1}>
            {reassignTxn?.merchant}
          </Text>
          <Text className="mb-3 px-1 font-sans text-xs text-muted-foreground">
            Pick the bucket this belongs to
          </Text>
          {visibleBuckets.map((b) => (
            <Pressable
              key={b.bucketId}
              accessibilityRole="button"
              disabled={assign.isPending}
              onPress={() =>
                reassignTxn && assign.mutate({ transactionId: reassignTxn.id, bucketId: b.bucketId })
              }
              className="flex-row items-center gap-2 rounded-xl px-2 active:bg-muted"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <View
                className="rounded-full"
                style={{ width: 10, height: 10, backgroundColor: customRampColors[b.colorRamp] }}
              />
              <Text className="flex-1 font-sans text-base text-foreground">{b.name}</Text>
              {b.description ? (
                <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1} style={{ maxWidth: 140 }}>
                  {b.description}
                </Text>
              ) : null}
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

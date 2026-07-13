import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type FiftyThirtyTwentyBucketWire } from "@compound/shared";
import { api } from "../../lib/api";
import { queryKeys } from "../../constants/queryKeys";
import { queryClient } from "../../lib/queryClient";
import { trackEvent } from "../../lib/analytics";
import { messageForError } from "../../lib/errors/messages";
import { ActionSheet, Badge, Card, ProgressArc, SkeletonRow, useToast } from "../ui";
import { BucketTransactionsSheet } from "../BucketTransactionsSheet";
import { FeedFooter, collapseFeed } from "./FeedFooter";
import { colors, methodColors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

const BUCKET_LABEL: Record<FiftyThirtyTwentyBucketWire, string> = {
  needs: "Needs",
  wants: "Wants",
  savings: "Savings",
};

function bucketColor(bucket: FiftyThirtyTwentyBucketWire): string {
  if (bucket === "needs") return methodColors.needs;
  if (bucket === "wants") return methodColors.wants;
  return methodColors.savings;
}

/**
 * 50/30/20 dashboard section (mobile mirror of
 * components/dashboard/fifty-thirty-twenty/FiftyThirtyTwentyDashboard.tsx):
 * three target-vs-actual rings ($ targets are SERVER-derived from income ×
 * pct — never computed or cached client-side) plus recent transactions with
 * their bucket pill; tapping a row reassigns via POST
 * /api/fifty-thirty-twenty/mappings (manual wins over AI).
 */
export function FiftyThirtyTwentySection() {
  const toast = useToast();
  const [reassignTxnId, setReassignTxnId] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: FiftyThirtyTwentyBucketWire; name: string; spent: number } | null>(null);
  const [feedExpanded, setFeedExpanded] = useState(false);

  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.fiftyThirtyTwentySummary,
    queryFn: () => api.budgetMethod.fiftyThirtyTwenty.summary(),
    staleTime: 5 * 60 * 1000,
  });

  const assign = useMutation({
    mutationFn: ({ transactionId, bucket }: { transactionId: string; bucket: FiftyThirtyTwentyBucketWire }) =>
      api.budgetMethod.fiftyThirtyTwenty.mapTransaction(transactionId, bucket),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized", { method: "fifty_thirty_twenty" });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.budgetMethod.fiftyThirtyTwentySummary,
      });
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
        <Card>{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</Card>
      </View>
    );
  }

  const reassignTxn = data.transactions.find((t) => t.id === reassignTxnId) ?? null;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">Your budget</Text>
      <Card>
        {/* Three rings */}
        <View className="flex-row justify-between">
          {data.buckets.map((b) => {
            const accent = bucketColor(b.bucket);
            const pct =
              b.targetCents !== null && b.targetCents > 0
                ? Math.round((b.actualCents / b.targetCents) * 100)
                : 0;
            const over = b.targetCents !== null && b.actualCents > b.targetCents;
            return (
              <Pressable
                key={b.bucket}
                accessibilityRole="button"
                accessibilityLabel={`See transactions in ${BUCKET_LABEL[b.bucket]}`}
                onPress={() => setDrill({ id: b.bucket, name: BUCKET_LABEL[b.bucket], spent: b.actualCents })}
                className="items-center active:opacity-70"
                style={{ flex: 1 }}
              >
                <ProgressArc
                  percent={pct}
                  size={88}
                  strokeWidth={8}
                  color={over ? methodColors.paceOver : accent}
                >
                  <Text className="font-sans text-sm font-bold text-foreground">{b.targetPct}%</Text>
                  <Text className="font-sans text-[10px] text-muted-foreground">
                    {BUCKET_LABEL[b.bucket]}
                  </Text>
                </ProgressArc>
                <Text className="mt-1.5 font-sans text-xs font-semibold text-foreground">
                  {formatCurrency(b.actualCents, { compact: true })}
                </Text>
                <Text className="font-sans text-[10px] text-muted-foreground">
                  {b.targetCents !== null
                    ? `of ${formatCurrency(b.targetCents, { compact: true })}`
                    : `${b.actualPct ?? 0}% of income`}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Recent transactions with bucket pills */}
        {data.transactions.length > 0 ? (
          <View className="mt-4 border-t border-border pt-3">
            <Text className="mb-1 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Recent spending
            </Text>
            {collapseFeed(data.transactions, feedExpanded).map((t) => (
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
                {t.bucket ? (
                  <View
                    className="rounded-full px-2 py-0.5"
                    style={{ backgroundColor: bucketColor(t.bucket) }}
                  >
                    <Text className="font-sans text-[10px] font-bold" style={{ color: colors.onPrimary }}>
                      {BUCKET_LABEL[t.bucket]}
                      {t.source === "ai" ? " · AI" : ""}
                    </Text>
                  </View>
                ) : (
                  <Badge label="Pick Bucket" variant="warning" />
                )}
              </Pressable>
            ))}
            <FeedFooter
              total={data.transactions.length}
              shownCount={collapseFeed(data.transactions, feedExpanded).length}
              expanded={feedExpanded}
              onToggle={() => setFeedExpanded((e) => !e)}
            />
          </View>
        ) : null}
      </Card>

      <ActionSheet
        isOpen={reassignTxn !== null}
        onClose={() => setReassignTxnId(null)}
        title={reassignTxn ? `Which bucket for ${reassignTxn.merchant}?` : ""}
        actions={(["needs", "wants", "savings"] as const).map((bucket) => ({
          label: BUCKET_LABEL[bucket],
          onPress: () => {
            if (reassignTxn) assign.mutate({ transactionId: reassignTxn.id, bucket });
          },
        }))}
      />

      <BucketTransactionsSheet
        bucketId={drill?.id ?? null}
        fallbackName={drill?.name}
        fallbackSpentCents={drill?.spent}
        onClose={() => setDrill(null)}
      />
    </View>
  );
}

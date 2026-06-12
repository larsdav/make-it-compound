import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type FiftyThirtyTwentyBucketWire } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, ErrorState, SkeletonRow, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const PCT_STEP = 5;
const BUCKET_LABEL: Record<FiftyThirtyTwentyBucketWire, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings",
};
const BUCKETS: FiftyThirtyTwentyBucketWire[] = ["needs", "wants", "savings"];

/** 50/30/20 split editor (Gap 13) — same ± steppers as onboarding; the three
 *  integers must sum to exactly 100 before Save enables. */
export default function FiftyThirtyTwentyPercentagesScreen() {
  const router = useRouter();
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const [pcts, setPcts] = useState<Record<FiftyThirtyTwentyBucketWire, number> | null>(null);

  useEffect(() => {
    if (pcts === null && state.data?.fiftyThirtyTwenty) {
      setPcts({
        needs:   state.data.fiftyThirtyTwenty.needsTargetPct,
        wants:   state.data.fiftyThirtyTwenty.wantsTargetPct,
        savings: state.data.fiftyThirtyTwenty.savingsTargetPct,
      });
    }
  }, [pcts, state.data]);

  const save = useMutation({
    mutationFn: (p: Record<FiftyThirtyTwentyBucketWire, number>) =>
      api.budgetMethod.targets.saveFiftyThirtyTwentyPercentages(p.needs, p.wants, p.savings),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.fiftyThirtyTwentySummary });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Percentage split updated", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (state.isError) {
    return (
      <Screen>
        <Header title="Percentage split" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  const incomeCents = state.data?.monthlyIncomeCents ?? null;
  const sum = pcts ? pcts.needs + pcts.wants + pcts.savings : 0;

  return (
    <Screen>
      <Header title="Percentage split" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {!pcts ? (
          <Card>{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            {incomeCents === null ? (
              <Card style={{ marginBottom: 12, backgroundColor: colors.warningSurface }}>
                <Text className="font-sans text-sm text-foreground">
                  Your income isn&apos;t set — update it first for accurate dollar amounts.
                </Text>
              </Card>
            ) : null}
            <Card>
              {BUCKETS.map((bucket) => (
                <View key={bucket} className="flex-row items-center justify-between py-2">
                  <View className="flex-1">
                    <Text className="font-sans text-base font-semibold text-foreground">
                      {BUCKET_LABEL[bucket]}
                    </Text>
                    {incomeCents !== null ? (
                      <Text className="font-sans text-xs text-muted-foreground">
                        {formatCurrency(Math.round((incomeCents * pcts[bucket]) / 100))}/month
                      </Text>
                    ) : null}
                  </View>
                  <View className="flex-row items-center gap-3">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Decrease ${BUCKET_LABEL[bucket]} percentage`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setPcts((p) => (p ? { ...p, [bucket]: Math.max(0, p[bucket] - PCT_STEP) } : p));
                      }}
                      className="items-center justify-center rounded-xl border border-border bg-surface"
                      style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-xl text-foreground">−</Text>
                    </Pressable>
                    <Text className="w-12 text-center font-sans text-base font-bold text-foreground">
                      {pcts[bucket]}%
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Increase ${BUCKET_LABEL[bucket]} percentage`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setPcts((p) => (p ? { ...p, [bucket]: Math.min(100, p[bucket] + PCT_STEP) } : p));
                      }}
                      className="items-center justify-center rounded-xl border border-border bg-surface"
                      style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-xl text-foreground">+</Text>
                    </Pressable>
                  </View>
                </View>
              ))}
              <Text
                className="mt-2 font-sans text-sm font-semibold"
                style={{ color: sum === 100 ? colors.success : colors.danger }}
              >
                Total: {sum}%{sum !== 100 ? " — must add up to 100%" : ""}
              </Text>
            </Card>
            <View className="mt-4">
              <Button loading={save.isPending} disabled={sum !== 100} onPress={() => save.mutate(pcts)}>
                Save
              </Button>
            </View>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

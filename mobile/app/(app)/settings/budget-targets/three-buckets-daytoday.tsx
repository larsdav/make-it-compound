import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, CurrencyInput, ErrorState, SkeletonRow, useToast } from "@/components/ui";

/** Plan Ahead day-to-day target editor (Gap 13), with the 3-month average as
 *  a reference point — same anchor as onboarding screen 3. */
export default function PlanAheadDaytodayScreen() {
  const router = useRouter();
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const average = useQuery({
    queryKey: queryKeys.budgetMethod.daytodayAverage,
    queryFn: api.budgetMethod.planAhead.daytodayAverage,
    staleTime: 10 * 60 * 1000,
  });
  const [targetCents, setTargetCents] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!touched && state.data?.planAhead) {
      setTargetCents(state.data.planAhead.daytodayBudgetCents);
    }
  }, [state.data, touched]);

  const save = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.targets.savePlanAheadDaytoday(cents),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Day-to-day target updated", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (state.isError) {
    return (
      <Screen>
        <Header title="Day-to-Day Budget" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Day-to-Day Budget" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {!state.data ? (
          <Card>{[0, 1].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            <Card>
              <Text className="mb-2 font-sans text-sm font-semibold text-foreground">
                Monthly day-to-day target
              </Text>
              <CurrencyInput
                valueCents={targetCents}
                onChangeCents={(cents) => {
                  setTouched(true);
                  setTargetCents(cents);
                }}
                accessibilityLabel="Day-to-day monthly budget"
              />
              {average.data ? (
                <Text className="mt-3 font-sans text-xs text-muted-foreground">
                  Your 3-month average is {formatCurrency(average.data.averageCents)}. Your current
                  target is{" "}
                  {formatCurrency(state.data.planAhead?.daytodayBudgetCents ?? 0)}.
                </Text>
              ) : null}
            </Card>
            <View className="mt-4">
              <Button
                loading={save.isPending}
                disabled={targetCents === null}
                onPress={() => targetCents !== null && save.mutate(targetCents)}
              >
                Save
              </Button>
            </View>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

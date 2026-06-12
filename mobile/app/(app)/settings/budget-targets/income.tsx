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

const METHOD_HINT: Record<string, string> = {
  zero_based:
    "Your category budgets won't change automatically — review them after saving to make sure every dollar is still assigned.",
  fifty_thirty_twenty:
    "Your needs/wants/savings dollar targets recompute from the new income automatically.",
  plan_ahead:
    "Your bills and targets stay the same — the leftover after fixed bills and savings updates automatically.",
  pay_yourself_first:
    "Your savings target recomputes from the new income if it's percentage-based.",
};

/** Shared income editor for every budget method (Gap 13). */
export default function IncomeUpdateScreen() {
  const router = useRouter();
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!touched && state.data) setIncomeCents(state.data.monthlyIncomeCents);
  }, [state.data, touched]);

  const save = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.targets.updateIncome(cents),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
      toast.show({ message: "Income updated", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (state.isError) {
    return (
      <Screen>
        <Header title="Income" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  const method = state.data?.method ?? null;
  const invalid = incomeCents === null || incomeCents <= 0;
  // Optional wire field (server may predate it): 'profile' means the income
  // is synced from the (household-summed) profile take-home — read-only here,
  // edited on the Profile screen (the PATCH would 409 `income_synced`).
  const syncedFromProfile = state.data?.incomeSource === "profile";

  return (
    <Screen>
      <Header title="Income" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {!state.data ? (
          <Card>{[0, 1].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : syncedFromProfile ? (
          <>
            <Card>
              <Text className="mb-2 font-sans text-sm font-semibold text-foreground">
                Monthly income
              </Text>
              <Text className="font-sans text-2xl font-bold text-foreground">
                {state.data.monthlyIncomeCents !== null
                  ? formatCurrency(state.data.monthlyIncomeCents)
                  : "Not set"}
              </Text>
              <Text className="mt-3 font-sans text-xs text-muted-foreground">
                Synced from the take-home income on your profile — for households, that&apos;s
                everyone&apos;s take-home combined. Change it there and your budget follows
                automatically.
              </Text>
            </Card>
            <View className="mt-4">
              <Button onPress={() => router.push("/(app)/settings/profile")}>
                Update in Profile
              </Button>
            </View>
          </>
        ) : (
          <>
            <Card>
              <Text className="mb-2 font-sans text-sm font-semibold text-foreground">
                Monthly income
              </Text>
              <CurrencyInput
                valueCents={incomeCents}
                onChangeCents={(cents) => {
                  setTouched(true);
                  setIncomeCents(cents);
                }}
                accessibilityLabel="Monthly income"
              />
              {touched && invalid ? (
                <Text className="mt-2 font-sans text-xs text-danger">
                  Income must be greater than $0
                </Text>
              ) : null}
              {method && METHOD_HINT[method] ? (
                <Text className="mt-3 font-sans text-xs text-muted-foreground">
                  {METHOD_HINT[method]}
                </Text>
              ) : null}
            </Card>
            <View className="mt-4">
              <Button
                loading={save.isPending}
                disabled={invalid}
                onPress={() => incomeCents !== null && save.mutate(incomeCents)}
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

import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { BudgetMethodWire } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { messageForError } from "@/lib/errors/messages";
import { METHOD_FLOW_ROUTE } from "@/constants/budgetMethods";
import { Screen } from "@/components/layout/Screen";
import { MethodPickerCards } from "@/components/onboarding/MethodPickerCards";
import { ErrorState, SkeletonHeading, SkeletonText, useToast } from "@/components/ui";

/**
 * /onboarding/welcome-back — one-time interstitial for users who predate the
 * budget-method system (mirror of the web /app/welcome-back): their accounts
 * and history are already set up, so this is a single "pick your method and
 * go" screen. Selection posts /api/budget-method/initialize (audited
 * separately from new-user onboarding) and continues into the method's flow.
 * The dashboard guard routes never-prompted users here once per launch.
 */
export default function WelcomeBackScreen() {
  const router = useRouter();
  const toast = useToast();
  const resolved = useBudgetMethod();
  const [pendingMethod, setPendingMethod] = useState<BudgetMethodWire | null>(null);

  const picker = useQuery({
    queryKey: queryKeys.budgetMethod.picker,
    queryFn: api.budgetMethod.picker,
    staleTime: 60 * 1000,
  });

  // A setup already in progress (or coach-locked method) resumes its flow;
  // a completed setup goes home — this screen is only for the no-row state.
  useEffect(() => {
    if (resolved.isLoading || pendingMethod !== null) return;
    if (resolved.isSetupComplete) {
      router.replace("/(app)");
      return;
    }
    if (resolved.method) router.replace(METHOD_FLOW_ROUTE[resolved.method]);
  }, [resolved.isLoading, resolved.isSetupComplete, resolved.method, pendingMethod, router]);

  const initialize = useMutation({
    mutationFn: (method: BudgetMethodWire) =>
      api.budgetMethod.initialize(method).then(() => method),
    onSuccess: (method) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
      router.replace(METHOD_FLOW_ROUTE[method]);
      setPendingMethod(null);
    },
    onError: (err) => {
      setPendingMethod(null);
      if (err instanceof ApiError && err.code === "already_complete") {
        router.replace("/(app)");
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
  });

  if (picker.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => void picker.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 32, paddingBottom: 32 }}>
        <Text className="font-sans text-3xl font-bold text-foreground">
          Welcome back — one quick step
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          We added budget methods to Compound. Pick the one that fits how you want to manage
          money and we&apos;ll get your dashboard ready.
        </Text>
        <View className="mt-6">
          {picker.isLoading || resolved.isLoading || resolved.method ? (
            <View className="gap-3">
              {[0, 1, 2, 3].map((i) => (
                <View key={i} className="rounded-2xl border border-border bg-surface p-4">
                  <SkeletonHeading delay={i * 80} />
                  <SkeletonText delay={i * 80} />
                </View>
              ))}
            </View>
          ) : (
            <MethodPickerCards
              methods={picker.data?.methods ?? []}
              coachRecommended={picker.data?.coachRecommended ?? null}
              pendingMethod={pendingMethod}
              onSelect={(method) => {
                setPendingMethod(method);
                initialize.mutate(method);
              }}
            />
          )}
        </View>
        <Text className="mt-6 font-sans text-xs text-muted-foreground">
          Your transaction history and connected accounts are already set up. Picking a method
          just tells Compound how to organize your money — it takes about 2 minutes.
        </Text>
      </ScrollView>
    </Screen>
  );
}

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
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useOnboardingStore } from "@/stores/onboarding";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { METHOD_FLOW_ROUTE } from "@/constants/budgetMethods";
import { Screen } from "@/components/layout/Screen";
import { MethodPickerCards } from "@/components/onboarding/MethodPickerCards";
import { ErrorState, SkeletonHeading, SkeletonText, useToast } from "@/components/ui";

/**
 * /onboarding/method — the budget-method picker for new users (mirror of the
 * web /app/onboarding/method). A coach-locked or already-chosen method skips
 * the picker straight into that method's flow; a completed setup returns to
 * the dashboard. Selection = POST /api/onboarding/method (server re-enforces
 * availability/locks regardless of what the cards show).
 */
export default function MethodPickerScreen() {
  const router = useRouter();
  const toast = useToast();
  const setStep = useOnboardingStore((s) => s.setStep);
  const setMethodName = useOnboardingStore((s) => s.setMethodName);
  const acceptedTerms = useOnboardingStore((s) => s.acceptedTerms);
  const resolved = useBudgetMethod();
  const { profile } = useCurrentUser();
  const [pendingMethod, setPendingMethod] = useState<BudgetMethodWire | null>(null);

  // A user whose budget setup is already complete but whose ACCOUNT
  // onboarding never finished (onboarding_completed_at null) must finish on
  // the celebration screen — that is the only place mobile POSTs
  // /api/onboarding/complete. Sending them to /(app) instead would bounce off
  // the (app) gate straight back to /onboarding/welcome (the trap a user with
  // a stamped budget_setup.completed_at but onboarding_step 0 hit). Mirrors
  // useFinishMethodSetup's new-user branch.
  const isNewUser = profile?.onboardingCompletedAt === null;
  const completeTarget = isNewUser ? "/onboarding/complete" : "/(app)";

  const picker = useQuery({
    queryKey: queryKeys.budgetMethod.picker,
    queryFn: api.budgetMethod.picker,
    staleTime: 60 * 1000,
  });

  // Coach-invited users (or anyone whose method is already resolved) never
  // see the picker — same skip the web page performs server-side.
  useEffect(() => {
    if (resolved.isLoading || pendingMethod !== null) return;
    if (resolved.isSetupComplete) {
      router.replace(completeTarget);
      return;
    }
    if (resolved.method) {
      setMethodName(resolved.methodName);
      router.replace(METHOD_FLOW_ROUTE[resolved.method]);
    }
  }, [resolved.isLoading, resolved.isSetupComplete, resolved.method, resolved.methodName, pendingMethod, completeTarget, router, setMethodName]);

  const select = useMutation({
    mutationFn: (method: BudgetMethodWire) => api.budgetMethod.select(method, acceptedTerms),
    onSuccess: ({ budgetMethod }) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "method-picker" });
      const card = picker.data?.methods.find((m) => m.method === budgetMethod);
      setMethodName(card?.name ?? null);
      setStep("method");
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
      router.push(METHOD_FLOW_ROUTE[budgetMethod]);
      setPendingMethod(null);
    },
    onError: (err) => {
      setPendingMethod(null);
      if (err instanceof ApiError && err.code === "already_complete") {
        router.replace(completeTarget);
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
          How do you want to budget?
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          Pick the approach that fits how you think about money. You can change it later in
          Settings.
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
                select.mutate(method);
              }}
            />
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

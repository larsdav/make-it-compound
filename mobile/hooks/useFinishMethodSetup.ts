import { useCallback } from "react";
import { useRouter } from "expo-router";
import { queryClient } from "../lib/queryClient";
import { queryKeys } from "../constants/queryKeys";
import { useCurrentUser } from "./useCurrentUser";

/**
 * Shared exit point for every budget-method onboarding flow. Busts the
 * method/dashboard caches, then routes by context:
 *   • brand-new user (account onboarding not yet complete) → the celebration
 *     screen, which POSTs /api/onboarding/complete (terms acceptance);
 *   • everyone else (method change, welcome-back migration, coach reset) →
 *     straight back to the dashboard.
 */
export function useFinishMethodSetup() {
  const router = useRouter();
  const { profile } = useCurrentUser();
  const isNewUser = profile?.onboardingCompletedAt === null;

  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    if (isNewUser) {
      router.replace("/onboarding/complete");
    } else {
      router.replace("/(app)");
    }
  }, [isNewUser, router]);
}

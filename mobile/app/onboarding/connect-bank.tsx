import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { usePlaidLink } from "@/hooks/usePlaidLink";
import { useOnboardingStore } from "@/stores/onboarding";
import { trackEvent } from "@/lib/analytics";
import { Screen } from "@/components/layout/Screen";
import { Button, ErrorState } from "@/components/ui";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function ConnectBankScreen() {
  const router = useRouter();
  const { openPlaidLink, isOpening } = usePlaidLink();
  const setBankConnected = useOnboardingStore((s) => s.setBankConnected);
  const setStep = useOnboardingStore((s) => s.setStep);
  const [exchanging, setExchanging] = useState(false);
  const [failed, setFailed] = useState(false);

  const goNext = () => {
    setStep("build-budget");
    router.push("/onboarding/build-budget");
  };

  const skip = () => {
    trackEvent("onboarding_step_completed", { step: "connect-bank", skipped: "true" });
    setBankConnected(false);
    goNext();
  };

  const connect = () => {
    setFailed(false);
    void openPlaidLink({
      onSuccess: async ({ publicToken, institutionId }) => {
        setExchanging(true);
        try {
          await api.plaid.exchange({ publicToken, institutionId });
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setBankConnected(true);
          trackEvent("onboarding_step_completed", { step: "connect-bank" });
          await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
          goNext();
        } catch {
          setFailed(true);
        } finally {
          setExchanging(false);
        }
      },
      onError: () => setFailed(true),
    });
  };

  if (failed) {
    return (
      <Screen>
        <View className="flex-1 justify-center">
          <ErrorState
            title="Bank connection didn't finish"
            body="No changes were made. You can retry, or skip and connect later from the Accounts tab."
            onRetry={connect}
          />
          <Pressable
            accessibilityRole="button"
            onPress={skip}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">
              I&apos;ll do this later
            </Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <View className="flex-1 justify-center px-6">
        <Text className="text-5xl">🔒</Text>
        <Text className="mt-5 font-sans text-3xl font-bold text-foreground">
          Connect your bank
        </Text>
        <Text className="mt-3 font-sans text-base text-muted-foreground">
          Bank-level encryption. Read-only access. We can never move money.
        </Text>
        <View className="mt-8">
          <Button size="lg" onPress={connect} loading={isOpening || exchanging}>
            Connect my bank
          </Button>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={skip}
          className="mt-4 items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-semibold text-primary">
            I&apos;ll do this later
          </Text>
        </Pressable>
      </View>
    </Screen>
  );
}

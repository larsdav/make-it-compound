import { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { api, ApiError } from "@/lib/api";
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
    setStep("method");
    router.push("/onboarding/method");
  };

  const skip = () => {
    trackEvent("onboarding_step_completed", { step: "connect-bank", skipped: "true" });
    setBankConnected(false);
    goNext();
  };

  const runExchange = async (
    publicToken: string,
    institutionId: string | null,
    confirmDuplicate: boolean,
  ) => {
    setExchanging(true);
    try {
      await api.plaid.exchange({
        publicToken,
        institutionId,
        ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setBankConnected(true);
      trackEvent("onboarding_step_completed", { step: "connect-bank" });
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      goNext();
    } catch (err) {
      // A household member already connected this exact account — it's already
      // in the shared view. Offer skip (default) vs. connect their own anyway.
      if (err instanceof ApiError && err.code === "household_duplicate") {
        const dup = (err.body?.duplicate ?? {}) as {
          ownerName?: string;
          institutionName?: string | null;
        };
        Alert.alert(
          `${dup.ownerName ?? "A household member"} already connected this`,
          `${dup.institutionName ?? "This bank"} is already in your shared household view, so you don't need to connect it again.`,
          [
            { text: "Skip — it's already shared", style: "cancel", onPress: () => { setBankConnected(true); goNext(); } },
            { text: "Connect anyway", onPress: () => void runExchange(publicToken, institutionId, true) },
          ],
        );
        return;
      }
      setFailed(true);
    } finally {
      setExchanging(false);
    }
  };

  const connect = () => {
    setFailed(false);
    void openPlaidLink({
      onSuccess: ({ publicToken, institutionId }) => runExchange(publicToken, institutionId, false),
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

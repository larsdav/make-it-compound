import { useEffect } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Screen } from "@/components/layout/Screen";
import { Button } from "@/components/ui";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import { flowHeaderStep, useOnboardingStore } from "@/stores/onboarding";
import { trackEvent } from "@/lib/analytics";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function OnboardingWelcomeScreen() {
  const router = useRouter();
  const acceptedTerms = useOnboardingStore((s) => s.acceptedTerms);
  const setAcceptedTerms = useOnboardingStore((s) => s.setAcceptedTerms);
  const setStep = useOnboardingStore((s) => s.setStep);

  useEffect(() => {
    trackEvent("onboarding_started");
  }, []);

  return (
    <Screen>
      <FlowHeader
        {...flowHeaderStep("welcome")}
        title="Let's set up your financial picture"
        subtitle="Takes about 3 minutes. We'll connect your bank and build your first budget."
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
        <Text className="text-5xl">🌱</Text>

        {/* The server records legal acceptance when onboarding completes —
            POST /api/onboarding/complete rejects without this consent. */}
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: acceptedTerms }}
          onPress={() => setAcceptedTerms(!acceptedTerms)}
          className="mt-8 flex-row items-center gap-3 active:opacity-80"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <View
            className="items-center justify-center rounded-md"
            style={{
              width: 24,
              height: 24,
              borderWidth: 2,
              borderColor: acceptedTerms ? colors.primary : colors.border,
              backgroundColor: acceptedTerms ? colors.primary : "transparent",
            }}
          >
            {acceptedTerms ? <Text className="text-xs font-bold text-white">✓</Text> : null}
          </View>
          <Text className="flex-1 font-sans text-sm text-muted-foreground">
            I agree to the{" "}
            <Text
              className="font-semibold text-primary"
              onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/terms")}
            >
              Terms of Service
            </Text>{" "}
            and{" "}
            <Text
              className="font-semibold text-primary"
              onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/privacy")}
            >
              Privacy Policy
            </Text>
          </Text>
        </Pressable>
      </ScrollView>

      <View className="px-6 pb-6">
        <Button
          size="lg"
          disabled={!acceptedTerms}
          onPress={() => {
            setStep("profile");
            router.push("/onboarding/profile");
          }}
        >
          Let&apos;s go →
        </Button>
      </View>
    </Screen>
  );
}

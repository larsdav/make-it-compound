import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Screen } from "@/components/layout/Screen";
import { Button } from "@/components/ui";
import { useOnboardingStore } from "@/stores/onboarding";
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
      <View className="flex-1 justify-center px-6">
        <Text className="text-5xl">🌱</Text>
        <Text className="mt-5 font-sans text-3xl font-bold text-foreground">
          Let&apos;s set up your financial picture
        </Text>
        <Text className="mt-3 font-sans text-base text-muted-foreground">
          Takes about 3 minutes. We&apos;ll connect your bank and build your first budget.
        </Text>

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

        <View className="mt-6">
          <Button
            size="lg"
            disabled={!acceptedTerms}
            onPress={() => {
              setStep("connect-bank");
              router.push("/onboarding/connect-bank");
            }}
          >
            Let&apos;s go →
          </Button>
        </View>
      </View>
    </Screen>
  );
}

import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { useOnboardingStore } from "@/stores/onboarding";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Button, useToast } from "@/components/ui";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function OnboardingCompleteScreen() {
  const router = useRouter();
  const toast = useToast();
  const bankConnected = useOnboardingStore((s) => s.bankConnected);
  const acceptedTerms = useOnboardingStore((s) => s.acceptedTerms);
  const budgetCategoryCount = useOnboardingStore((s) => s.budgetCategoryCount);
  const reset = useOnboardingStore((s) => s.reset);

  // Simple scale + fade entrance (no Lottie dependency).
  const scale = useSharedValue(0.4);
  const opacity = useSharedValue(0);
  useEffect(() => {
    scale.value = withSpring(1, { damping: 12 });
    opacity.value = withTiming(1, { duration: 400 });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, [scale, opacity]);
  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: opacity.value,
  }));

  const complete = useMutation({
    // Records onboarding_completed_at server-side (and legal acceptance —
    // the welcome step's checkbox) so the next boot stops redirecting here.
    mutationFn: (target: "/(app)" | "/(app)/coach") =>
      api.onboarding.complete(acceptedTerms).then(() => target),
    onSuccess: async (target) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.boot });
      reset();
      router.replace(target);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  return (
    <Screen>
      <View className="flex-1 justify-center px-6">
        <Animated.View style={animStyle} className="items-center">
          <Text className="text-6xl">🎉</Text>
          <Text className="mt-5 text-center font-sans text-3xl font-bold text-foreground">
            You&apos;re all set
          </Text>
        </Animated.View>
        <View className="mt-8 gap-2">
          <Text className="font-sans text-base text-foreground">
            {bankConnected ? "✓ Bank connected" : "⏭ Bank skipped — connect anytime from Accounts"}
          </Text>
          <Text className="font-sans text-base text-foreground">
            ✓ {budgetCategoryCount} budget {budgetCategoryCount === 1 ? "category" : "categories"} created
          </Text>
        </View>
        <View className="mt-10">
          <Button size="lg" loading={complete.isPending} onPress={() => complete.mutate("/(app)")}>
            Go to my dashboard
          </Button>
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={complete.isPending}
          onPress={() => complete.mutate("/(app)/coach")}
          className="mt-4 items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-semibold text-primary">
            Connect with a coach
          </Text>
        </Pressable>
      </View>
    </Screen>
  );
}

import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  BIGGEST_STRESS_OPTIONS,
  EMERGENCY_FUND_OPTIONS,
  type BiggestStress,
  type EmergencyFundStatus,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { useOnboardingStore } from "@/stores/onboarding";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Button, CurrencyInput, Input, useToast } from "@/components/ui";
import { FormSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/**
 * /onboarding/profile — mobile mirror of the web wizard's "Tell Us About
 * Yourself" step (OnboardingWizard.tsx step 1). Collects name (required),
 * household size, monthly take-home income, and the two survey questions
 * (biggest money stress + emergency-fund status).
 *
 * Saves name/household/income via PATCH /api/profile and the survey via
 * POST /api/onboarding/answers (only when both questions are answered, matching
 * web's fire-and-forget behaviour). The survey feeds the First-Insight engine
 * and weekly Budget Health Score.
 */
export default function OnboardingProfileScreen() {
  const router = useRouter();
  const toast = useToast();
  const setStep = useOnboardingStore((s) => s.setStep);

  const [name, setName] = useState("");
  const [householdSize, setHouseholdSize] = useState("");
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [stress, setStress] = useState<BiggestStress | null>(null);
  const [emergencyFund, setEmergencyFund] = useState<EmergencyFundStatus | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [prefilled, setPrefilled] = useState(false);

  // Prefill from the existing profile (provisioned at first login) so a user
  // who resumes onboarding doesn't retype what's already saved.
  const profile = useQuery({
    queryKey: queryKeys.profile,
    queryFn: api.profile.get,
    staleTime: 5 * 60 * 1000,
  });
  useEffect(() => {
    if (prefilled || !profile.data) return;
    setPrefilled(true);
    setName(profile.data.fullName ?? "");
    setHouseholdSize(profile.data.householdSize != null ? String(profile.data.householdSize) : "");
    setIncomeCents(profile.data.monthlyIncomeCents);
  }, [prefilled, profile.data]);

  const goNext = () => {
    setStep("connect-bank");
    router.push("/onboarding/connect-bank");
  };

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError("Your name is required");
      return;
    }
    const parsedHousehold = householdSize.trim() ? parseInt(householdSize, 10) : null;

    setSaving(true);
    try {
      await api.profile.update({
        fullName: trimmed,
        householdSize:
          parsedHousehold != null && Number.isFinite(parsedHousehold) ? parsedHousehold : null,
        monthlyIncomeCents: incomeCents,
      });

      // Survey is saved only when both questions are answered — mirrors the
      // web wizard, which fires saveOnboardingAnswers conditionally.
      if (stress && emergencyFund) {
        await api.onboarding.answers({
          monthlyTakeHome: incomeCents ?? 0,
          biggestStress: stress,
          emergencyFundStatus: emergencyFund,
        });
      }

      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "profile" });
      // The new name/income live in the cached profile + boot snapshot.
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
      goNext();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setSaving(false);
    }
  };

  const header = (
    <View className="px-6 pt-4">
      <Text className="font-sans text-2xl font-bold text-foreground">Tell us about yourself</Text>
      <Text className="mt-1 font-sans text-sm text-muted-foreground">
        This helps personalize your financial picture.
      </Text>
    </View>
  );

  if (profile.isLoading) {
    return (
      <Screen>
        {header}
        <FormSkeleton label="Loading your profile" fields={3} trailingBlockHeight={220} />
      </Screen>
    );
  }

  return (
    <Screen keyboardAware>
      {header}
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}
        keyboardShouldPersistTaps="handled"
      >
        <Input
          label="Your name"
          value={name}
          onChangeText={(t) => {
            setName(t);
            if (nameError) setNameError(null);
          }}
          placeholder="Jane Smith"
          maxLength={100}
          autoComplete="name"
          error={nameError ?? undefined}
        />

        <View className="mt-4">
          <Input
            label="Household size"
            value={householdSize}
            onChangeText={(t) => setHouseholdSize(t.replace(/[^0-9]/g, ""))}
            placeholder="2"
            inputMode="numeric"
            maxLength={2}
            hint="How many people share this budget"
          />
        </View>

        <View className="mt-4">
          <Text className="mb-1 font-sans text-sm font-medium text-foreground">
            Monthly take-home income
          </Text>
          <Text className="mb-2 font-sans text-xs text-muted-foreground">After taxes, optional.</Text>
          <CurrencyInput
            valueCents={incomeCents}
            onChangeCents={setIncomeCents}
            accessibilityLabel="Monthly take-home income"
          />
        </View>

        {/* Biggest money stress */}
        <Text className="mb-2 mt-6 font-sans text-sm font-medium text-foreground">
          What&apos;s your biggest money stress?
        </Text>
        <View className="gap-2">
          {BIGGEST_STRESS_OPTIONS.map(([value, label]) => {
            const active = stress === value;
            return (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setStress(active ? null : value);
                }}
                className="flex-row items-center justify-between rounded-xl border bg-surface px-4 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, borderColor: active ? colors.primary : colors.border }}
              >
                <Text className="flex-1 font-sans text-base text-foreground">{label}</Text>
                {active ? <Text style={{ color: colors.primary }}>✓</Text> : null}
              </Pressable>
            );
          })}
        </View>

        {/* Emergency fund status */}
        <Text className="mb-2 mt-6 font-sans text-sm font-medium text-foreground">
          Emergency fund status
        </Text>
        <View className="gap-2">
          {EMERGENCY_FUND_OPTIONS.map(([value, label]) => {
            const active = emergencyFund === value;
            return (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setEmergencyFund(active ? null : value);
                }}
                className="flex-row items-center justify-between rounded-xl border bg-surface px-4 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, borderColor: active ? colors.primary : colors.border }}
              >
                <Text className="flex-1 font-sans text-base text-foreground">{label}</Text>
                {active ? <Text style={{ color: colors.primary }}>✓</Text> : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>

      <View className="px-6 pb-6">
        <Button size="lg" loading={saving} onPress={() => void save()}>
          Continue →
        </Button>
      </View>
    </Screen>
  );
}

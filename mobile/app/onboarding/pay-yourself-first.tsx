import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type PayYourselfFirstTargetTypeWire } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useFinishMethodSetup } from "@/hooks/useFinishMethodSetup";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import { Button, CurrencyInput, ErrorState, SkeletonRow, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

type Step = 1 | 2 | 3;
const TOTAL_STEPS = 3;
const SUGGESTED_PCTS = [10, 15, 20] as const;
const MIN_PCT = 5;
const MAX_PCT = 50;

/**
 * /onboarding/pay-yourself-first — mobile mirror of the web
 * PayYourselfFirstFlow: income → savings target (fixed $ OR percentage,
 * with the live "available to spend" readout — the whole method in one
 * number) → summary + complete. Derived cents are SERVER-computed on save;
 * this screen only previews them ($1 floor mirrors the server).
 */
export default function PayYourselfFirstFlowScreen() {
  const toast = useToast();
  const finish = useFinishMethodSetup();
  const [step, setStep] = useState<Step>(1);
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [targetType, setTargetType] = useState<PayYourselfFirstTargetTypeWire>("percentage");
  const [pct, setPct] = useState(15);
  const [fixedCents, setFixedCents] = useState<number | null>(null);
  const [resumed, setResumed] = useState(false);

  // Resume: restore saved income + target over the defaults.
  const setupState = useQuery({
    queryKey: queryKeys.budgetMethod.payYourselfFirstSetupState,
    queryFn: api.budgetMethod.payYourselfFirst.setupState,
    staleTime: 0,
  });
  useEffect(() => {
    if (resumed || !setupState.data) return;
    setResumed(true);
    const d = setupState.data;
    if (d.monthlyIncomeCents !== null) setIncomeCents(d.monthlyIncomeCents);
    // Income is read-only when synced from the (household-summed) profile
    // take-home — skip the income step entirely (mirrors the web flow,
    // PayYourselfFirstFlow.tsx) so a synced user is never stranded on a
    // non-editable field. Start directly on the savings-target step.
    if (d.incomeSyncedFromProfile && d.monthlyIncomeCents !== null && d.monthlyIncomeCents > 0) {
      setStep(2);
    }
    if (d.savingsTarget) {
      setTargetType(d.savingsTarget.type);
      if (d.savingsTarget.type === "percentage") setPct(d.savingsTarget.value);
      else setFixedCents(d.savingsTarget.value);
    }
  }, [resumed, setupState.data]);

  // Live preview of the method's one number ($1 floor mirrors the server).
  const targetCents = useMemo((): number | null => {
    if (targetType === "fixed_amount") return fixedCents;
    if (incomeCents === null) return null;
    return Math.max(100, Math.round((incomeCents * pct) / 100));
  }, [targetType, fixedCents, incomeCents, pct]);
  const availableCents =
    incomeCents !== null && targetCents !== null ? incomeCents - targetCents : null;
  const targetPctOfIncome =
    incomeCents !== null && incomeCents > 0 && targetCents !== null
      ? Math.round((targetCents / incomeCents) * 100)
      : null;
  const targetValid =
    targetCents !== null && targetCents > 0 &&
    (targetType === "percentage" || incomeCents === null || targetCents < incomeCents);

  const saveIncome = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.payYourselfFirst.saveIncome(cents),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "pay-yourself-first-income" });
      setStep(2);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const saveTarget = useMutation({
    mutationFn: () =>
      api.budgetMethod.payYourselfFirst.saveSavingsTarget(
        targetType,
        targetType === "percentage" ? pct : (fixedCents ?? 0),
      ),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "pay-yourself-first-target" });
      setStep(3);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const complete = useMutation({
    mutationFn: () => api.budgetMethod.payYourselfFirst.complete(),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "pay-yourself-first-complete" });
      finish();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (setupState.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => void setupState.refetch()} />
      </Screen>
    );
  }

  if (step === 1) {
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={1}
          totalSteps={TOTAL_STEPS}
          title="How much do you bring home each month?"
          subtitle="After taxes. If your income varies, use your typical lower month."
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16 }} keyboardShouldPersistTaps="handled">
          {setupState.isLoading ? (
            <SkeletonRow />
          ) : (
            <>
              <CurrencyInput
                valueCents={incomeCents}
                onChangeCents={setIncomeCents}
                editable={setupState.data?.incomeSyncedFromProfile !== true}
                accessibilityLabel="Monthly take-home income"
              />
              {setupState.data?.incomeSyncedFromProfile === true ? (
                <Text className="mt-3 font-sans text-xs text-muted-foreground">
                  Synced from the take-home income on your profile — for households,
                  everyone&apos;s take-home combined. To change it, update your profile in
                  Settings.
                </Text>
              ) : null}
            </>
          )}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveIncome.isPending}
            disabled={incomeCents === null || incomeCents <= 0}
            onPress={() => incomeCents !== null && saveIncome.mutate(incomeCents)}
          >
            Set my savings target →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 2) {
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={2}
          totalSteps={TOTAL_STEPS}
          title="Set your savings target"
          subtitle="Move your savings first — then spend the rest however you like."
          onBack={() => setStep(1)}
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {/* Segmented control: % of income vs fixed $ */}
          <View
            className="mb-5 flex-row rounded-2xl border p-1"
            style={{ borderColor: colors.border }}
            accessibilityRole="radiogroup"
          >
            {([
              ["percentage", "% of income"],
              ["fixed_amount", "Fixed amount"],
            ] as const).map(([type, label]) => {
              const active = targetType === type;
              return (
                <Pressable
                  key={type}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  onPress={() => setTargetType(type)}
                  className="flex-1 items-center justify-center rounded-xl active:opacity-70"
                  style={{
                    minHeight: MIN_TOUCH_TARGET,
                    backgroundColor: active ? colors.primary : "transparent",
                  }}
                >
                  <Text
                    className="font-sans text-sm font-semibold"
                    style={{ color: active ? colors.onPrimary : colors.foreground }}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {targetType === "percentage" ? (
            <View className="mb-5 rounded-2xl border bg-surface p-4" style={{ borderColor: colors.border }}>
              <View className="flex-row items-center justify-between">
                <Text className="font-sans text-base font-bold text-foreground">
                  Save {pct}% of income
                </Text>
                <View className="flex-row items-center gap-3">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Decrease savings percentage"
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setPct((p) => Math.max(MIN_PCT, p - 1));
                    }}
                    className="items-center justify-center rounded-full border border-border active:opacity-70"
                    style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-xl text-foreground">−</Text>
                  </Pressable>
                  <Text className="font-sans text-xl font-bold text-foreground" style={{ minWidth: 52, textAlign: "center" }}>
                    {pct}%
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Increase savings percentage"
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setPct((p) => Math.min(MAX_PCT, p + 1));
                    }}
                    className="items-center justify-center rounded-full border border-border active:opacity-70"
                    style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-xl text-foreground">＋</Text>
                  </Pressable>
                </View>
              </View>
              {targetCents !== null ? (
                <Text className="mt-1 font-sans text-sm font-semibold" style={{ color: colors.success }}>
                  {formatCurrency(targetCents, { compact: true })}/month
                </Text>
              ) : null}
            </View>
          ) : (
            <View className="mb-5">
              <CurrencyInput
                valueCents={fixedCents}
                onChangeCents={setFixedCents}
                accessibilityLabel="Monthly savings amount"
              />
              {/* Suggested chips: 10/15/20% of income as dollar amounts */}
              {incomeCents !== null ? (
                <View className="mt-3 flex-row flex-wrap gap-2">
                  {SUGGESTED_PCTS.map((p) => {
                    const cents = Math.round((incomeCents * p) / 100);
                    const active = fixedCents === cents;
                    return (
                      <Pressable
                        key={p}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        onPress={() => setFixedCents(cents)}
                        className="rounded-full border px-3 py-2 active:opacity-70"
                        style={{
                          minHeight: 36,
                          borderColor: active ? colors.primary : colors.border,
                          backgroundColor: active ? colors.primary : colors.surface,
                        }}
                      >
                        <Text
                          className="font-sans text-sm font-medium"
                          style={{ color: active ? colors.onPrimary : colors.foreground }}
                        >
                          {formatCurrency(cents, { compact: true })} ({p}%)
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </View>
          )}

          {/* The whole method in one number */}
          <View className="mb-4 rounded-2xl p-4" style={{ backgroundColor: colors.muted }}>
            <View className="flex-row items-baseline justify-between">
              <Text className="font-sans text-sm text-muted-foreground">You&apos;ll save:</Text>
              <Text className="font-sans text-base font-bold" style={{ color: colors.success }}>
                {targetCents !== null ? `${formatCurrency(targetCents, { compact: true })}/month` : "—"}
              </Text>
            </View>
            <View className="mt-1 flex-row items-baseline justify-between">
              <Text className="font-sans text-sm text-muted-foreground">Available to spend:</Text>
              <Text className="font-sans text-3xl font-bold text-foreground">
                {availableCents !== null ? `${formatCurrency(availableCents, { compact: true })}/month` : "—"}
              </Text>
            </View>
          </View>

          <Text className="font-sans text-xs text-muted-foreground">
            You don&apos;t need to track categories. Just make sure your savings transfer happens
            on payday — then spend the rest however you like.
          </Text>
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveTarget.isPending}
            disabled={!targetValid}
            onPress={() => saveTarget.mutate()}
          >
            Lock in my target →
          </Button>
        </View>
      </Screen>
    );
  }

  // Step 3 — summary + complete
  return (
    <Screen>
      <FlowHeader
        step={3}
        totalSteps={TOTAL_STEPS}
        title="Your plan is set"
        subtitle={
          targetCents !== null
            ? `Every time you get paid, move ${formatCurrency(targetCents, { compact: true })} to savings first. The rest is yours to spend — no tracking required.`
            : "Move your savings first. The rest is yours to spend — no tracking required."
        }
        onBack={() => setStep(2)}
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
        <View className="rounded-2xl border bg-surface p-4" style={{ borderColor: colors.border }}>
          <View className="flex-row items-baseline justify-between" style={{ minHeight: 28 }}>
            <Text className="font-sans text-sm text-muted-foreground">Monthly income</Text>
            <Text className="font-sans text-base font-semibold text-foreground">
              {incomeCents !== null ? formatCurrency(incomeCents, { compact: true }) : "—"}
            </Text>
          </View>
          <View className="flex-row items-baseline justify-between" style={{ minHeight: 28 }}>
            <Text className="font-sans text-sm text-muted-foreground">You save first</Text>
            <Text className="font-sans text-base font-bold" style={{ color: colors.success }}>
              {targetCents !== null ? formatCurrency(targetCents, { compact: true }) : "—"}
            </Text>
          </View>
          <View
            className="mt-2 flex-row items-baseline justify-between border-t border-border pt-2"
            style={{ minHeight: 40 }}
          >
            <Text className="font-sans text-sm font-semibold text-foreground">Available to spend</Text>
            <Text className="font-sans text-2xl font-bold text-foreground">
              {availableCents !== null ? formatCurrency(availableCents, { compact: true }) : "—"}
            </Text>
          </View>
        </View>

        {/* Gentle nudge (not a blocker) when the target is under 10% */}
        {targetPctOfIncome !== null && targetPctOfIncome < 10 ? (
          <View className="mt-3 rounded-2xl px-4 py-3" style={{ backgroundColor: colors.warningSurface }}>
            <Text className="font-sans text-xs" style={{ color: colors.warning }}>
              Most financial coaches suggest saving at least 10% of income. You can adjust this
              anytime from your settings.
            </Text>
          </View>
        ) : null}
      </ScrollView>
      <View className="px-6 pb-6">
        <Button size="lg" loading={complete.isPending} onPress={() => complete.mutate()}>
          Go to my dashboard 🎉
        </Button>
      </View>
    </Screen>
  );
}

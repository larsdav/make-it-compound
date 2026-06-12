import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type CustomTemplateBucketWire } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useFinishMethodSetup } from "@/hooks/useFinishMethodSetup";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import { Button, CurrencyInput, EmptyState, ErrorState, SkeletonRow, useToast } from "@/components/ui";
import { colors, customRampColors } from "@/constants/colors";

type Step = 1 | 2 | 3;
const TOTAL_STEPS = 3;

/**
 * /onboarding/custom — the coach-defined method's setup flow (mobile mirror
 * of CustomFlow.tsx on web): meet the coach's framework → income →
 * personalized bucket targets → complete. The template captured by the GET
 * at flow start is the SNAPSHOT this client runs on — coach edits mid-flow
 * don't shift the screens (snapshot pattern, Sprint 4).
 *
 * Target rules (server-enforced, mirrored here for inline validation):
 * every fixed/percentage bucket needs a target; when ALL buckets are
 * targeted the sum must equal income exactly, otherwise it must not exceed
 * income (stable code `allocation_mismatch`).
 */
export default function CustomFlowScreen() {
  const router = useRouter();
  const toast = useToast();
  const finish = useFinishMethodSetup();
  const [step, setStep] = useState<Step>(1);
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [targets, setTargets] = useState<Map<string, number | null>>(new Map());
  const [resumed, setResumed] = useState(false);

  const setupState = useQuery({
    queryKey: queryKeys.budgetMethod.customSetupState,
    queryFn: api.budgetMethod.custom.setupState,
    staleTime: 0,
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.code === "no_coach_template") && failureCount < 2,
  });

  const template = setupState.data;
  const activeBuckets: CustomTemplateBucketWire[] = (template?.buckets ?? []).filter((b) => !b.archived);

  // Resume: saved income + previously personalized targets.
  useEffect(() => {
    if (resumed || !template) return;
    setResumed(true);
    if (template.monthlyIncomeCents !== null) setIncomeCents(template.monthlyIncomeCents);
    if (template.existingTargets.length > 0) {
      setTargets(new Map(template.existingTargets.map((t) => [t.bucketId, t.targetValueCents])));
    }
  }, [resumed, template]);

  // Prefill coach-derived defaults once income is known: fixed buckets get
  // the coach's amount, percentage buckets income × pct.
  const prefillTargets = (income: number) => {
    setTargets((prev) => {
      const next = new Map(prev);
      for (const b of activeBuckets) {
        if (next.get(b.id) !== undefined && next.get(b.id) !== null) continue;
        if (b.targetType === "fixed_amount" && b.targetValue !== null) {
          next.set(b.id, b.targetValue);
        } else if (b.targetType === "percentage" && b.targetValue !== null) {
          next.set(b.id, Math.round((income * b.targetValue) / 100));
        }
      }
      return next;
    });
  };

  const saveIncome = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.custom.saveIncome(cents),
    onSuccess: (_data, cents) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "custom-income" });
      prefillTargets(cents);
      setStep(3);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const complete = useMutation({
    mutationFn: () =>
      api.budgetMethod.custom.complete(
        activeBuckets
          .filter((b) => b.targetType !== "untargeted")
          .map((b) => ({ bucketId: b.id, targetValueCents: targets.get(b.id) ?? 0 })),
      ),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "custom-complete" });
      finish();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // No qualifying coach/template (409 no_coach_template) — explain and exit.
  if (
    setupState.isError &&
    setupState.error instanceof ApiError &&
    setupState.error.code === "no_coach_template"
  ) {
    return (
      <Screen>
        <EmptyState
          icon="🧭"
          title="No custom framework yet"
          body="This method uses a framework your coach builds. Ask your coach to publish one, or pick a different method."
          action={{ label: "Pick a Different Method", onPress: () => router.replace("/onboarding/method") }}
        />
      </Screen>
    );
  }
  if (setupState.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => void setupState.refetch()} />
      </Screen>
    );
  }
  if (setupState.isLoading || !template) {
    return (
      <Screen>
        <View className="px-6 pt-10">{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</View>
      </Screen>
    );
  }

  if (step === 1) {
    return (
      <Screen>
        <FlowHeader
          step={1}
          totalSteps={TOTAL_STEPS}
          title={template.templateName}
          subtitle={
            template.coachName
              ? `Your coach ${template.coachName} built this framework for their clients.`
              : "Your coach built this framework for their clients."
          }
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
          {template.templateDescription ? (
            <Text className="mb-4 font-sans text-sm text-muted-foreground">
              {template.templateDescription}
            </Text>
          ) : null}
          {activeBuckets.map((b) => (
            <View
              key={b.id}
              className="mb-3 rounded-2xl border bg-surface p-4"
              style={{
                borderColor: colors.border,
                borderLeftWidth: 4,
                borderLeftColor: customRampColors[b.colorRamp],
              }}
            >
              <Text className="font-sans text-base font-bold text-foreground">{b.name}</Text>
              {b.description ? (
                <Text className="mt-1 font-sans text-sm text-muted-foreground">{b.description}</Text>
              ) : null}
              {b.exampleTransactions.length > 0 ? (
                <Text className="mt-1 font-sans text-xs text-muted-foreground" numberOfLines={2}>
                  e.g. {b.exampleTransactions.join(" · ")}
                </Text>
              ) : null}
            </View>
          ))}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button size="lg" onPress={() => setStep(2)}>
            Make it mine →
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
          title="What's your monthly income?"
          subtitle="Your take-home pay — it sets the size of each bucket."
          onBack={() => setStep(1)}
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16 }} keyboardShouldPersistTaps="handled">
          <CurrencyInput
            valueCents={incomeCents}
            onChangeCents={setIncomeCents}
            editable={template?.incomeSyncedFromProfile !== true}
            accessibilityLabel="Monthly take-home income"
          />
          {template?.incomeSyncedFromProfile === true ? (
            <Text className="mt-3 font-sans text-xs text-muted-foreground">
              Synced from the take-home income on your profile — for households,
              everyone&apos;s take-home combined. To change it, update your profile in
              Settings.
            </Text>
          ) : null}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveIncome.isPending}
            disabled={incomeCents === null || incomeCents <= 0}
            onPress={() => incomeCents !== null && saveIncome.mutate(incomeCents)}
          >
            Set my targets →
          </Button>
        </View>
      </Screen>
    );
  }

  // Step 3 — personalized bucket targets + complete.
  const targetedBuckets = activeBuckets.filter((b) => b.targetType !== "untargeted");
  const allTargeted = activeBuckets.every((b) => b.targetType !== "untargeted");
  const assigned = targetedBuckets.reduce((sum, b) => sum + (targets.get(b.id) ?? 0), 0);
  const everyTargetSet = targetedBuckets.every((b) => (targets.get(b.id) ?? null) !== null);
  const income = incomeCents ?? 0;
  const balanced = allTargeted ? assigned === income : assigned <= income;
  const canComplete = everyTargetSet && income > 0 && balanced;

  return (
    <Screen keyboardAware>
      <FlowHeader
        step={3}
        totalSteps={TOTAL_STEPS}
        title="Set your bucket targets"
        subtitle={
          allTargeted
            ? "Your targets need to add up to exactly your income."
            : "Your targets can't add up to more than your income — anything left is unallocated."
        }
        onBack={() => setStep(2)}
      />
      <View className="mx-6 mt-3 rounded-2xl p-3" style={{ backgroundColor: colors.muted }}>
        <Text
          className="font-sans text-sm font-bold"
          style={{ color: balanced && everyTargetSet ? colors.success : colors.danger }}
        >
          {formatCurrency(assigned, { compact: true })} assigned of{" "}
          {formatCurrency(income, { compact: true })} income
          {!allTargeted && income > assigned
            ? ` · ${formatCurrency(income - assigned, { compact: true })} unallocated`
            : ""}
        </Text>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        {activeBuckets.map((b) => (
          <View
            key={b.id}
            className="mb-3 rounded-2xl border bg-surface p-4"
            style={{
              borderColor: colors.border,
              borderLeftWidth: 4,
              borderLeftColor: customRampColors[b.colorRamp],
            }}
          >
            <Text className="font-sans text-base font-bold text-foreground">{b.name}</Text>
            {b.targetType === "untargeted" ? (
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                No target — tracked, not budgeted.
              </Text>
            ) : (
              <>
                {b.targetType === "percentage" && b.targetValue !== null ? (
                  <Text className="mt-1 font-sans text-xs text-muted-foreground">
                    Your coach suggests {b.targetValue}% of income
                  </Text>
                ) : null}
                <View className="mt-2">
                  <CurrencyInput
                    valueCents={targets.get(b.id) ?? null}
                    onChangeCents={(cents) =>
                      setTargets((prev) => new Map(prev).set(b.id, cents))
                    }
                    accessibilityLabel={`${b.name} monthly target`}
                  />
                </View>
              </>
            )}
          </View>
        ))}
      </ScrollView>
      <View className="px-6 pb-6">
        <Button
          size="lg"
          loading={complete.isPending}
          disabled={!canComplete}
          onPress={() => complete.mutate()}
        >
          {canComplete ? "Finish setup 🎉" : allTargeted ? "Match your income to finish" : "Stay within your income to finish"}
        </Button>
      </View>
    </Screen>
  );
}

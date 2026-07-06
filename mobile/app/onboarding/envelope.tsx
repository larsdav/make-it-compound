import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useFinishMethodSetup } from "@/hooks/useFinishMethodSetup";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import { Button, CurrencyInput, ErrorState, Input, SkeletonRow, useToast } from "@/components/ui";
import { colors, methodColors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Mirrors ENVELOPE_DEFAULT_ENVELOPES in lib/budget-methods/defaults.ts (the
 *  server's analytics allowlist) — keep in lockstep. */
const DEFAULT_ENVELOPES: readonly { name: string; color: string }[] = [
  { name: "Groceries",     color: "green" },
  { name: "Dining out",    color: "coral" },
  { name: "Gas",           color: "amber" },
  { name: "Fun money",     color: "purple" },
  { name: "Clothing",      color: "pink" },
  { name: "Personal care", color: "teal" },
  { name: "Household",     color: "blue" },
  { name: "Gifts",         color: "gray" },
];

type Step = 1 | 2 | 3;
const TOTAL_STEPS = 3;

interface EnvelopeDraft {
  key: string;
  name: string;
  color: string;
  cents: number | null;
}

function defaultDrafts(): EnvelopeDraft[] {
  return DEFAULT_ENVELOPES.map((e) => ({ key: e.name, name: e.name, color: e.color, cents: null }));
}

/**
 * /onboarding/envelope — fund your envelopes (mobile mirror of
 * EnvelopeFlow.tsx on web): income → envelope funding (ADVISORY readout only
 * — envelopes don't have to sum to income; leftovers AND overspending carry
 * into next month) → review + complete.
 */
export default function EnvelopeFlowScreen() {
  const toast = useToast();
  const finish = useFinishMethodSetup();
  const [step, setStep] = useState<Step>(1);
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<EnvelopeDraft[]>(defaultDrafts);
  const [resumed, setResumed] = useState(false);

  // Resume: restore saved income + envelopes over the defaults.
  const setupState = useQuery({
    queryKey: queryKeys.budgetMethod.envelopeSetupState,
    queryFn: api.budgetMethod.envelope.setupState,
    staleTime: 0,
  });
  useEffect(() => {
    if (resumed || !setupState.data) return;
    setResumed(true);
    if (setupState.data.monthlyIncomeCents !== null) {
      setIncomeCents(setupState.data.monthlyIncomeCents);
    }
    // Income is read-only when synced from the (household-summed) profile
    // take-home — skip the income step (mirrors the web flow) so a synced user
    // is never stranded on a non-editable field.
    if (
      setupState.data.incomeSyncedFromProfile &&
      setupState.data.monthlyIncomeCents !== null &&
      setupState.data.monthlyIncomeCents > 0
    ) {
      setStep(2);
    }
    if (setupState.data.envelopes.length > 0) {
      setDrafts(
        [...setupState.data.envelopes]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((e, i) => ({
            key: `saved-${i}-${e.name}`,
            name: e.name,
            color: e.color ?? "green",
            cents: e.monthlyFundingCents,
          })),
      );
    }
  }, [resumed, setupState.data]);

  const fundedCents = drafts.reduce((sum, d) => sum + (d.cents ?? 0), 0);
  const unfundedCents = (incomeCents ?? 0) - fundedCents;
  const funded = drafts.filter((d) => d.name.trim().length > 0 && (d.cents ?? 0) > 0);

  const saveIncome = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.envelope.saveIncome(cents),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "envelope-income" });
      setStep(2);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const saveEnvelopes = useMutation({
    mutationFn: () =>
      api.budgetMethod.envelope.saveEnvelopes(
        funded.map((d, i) => ({
          name: d.name.trim(),
          color: d.color,
          monthlyFundingCents: d.cents ?? 0,
          sortOrder: i,
        })),
      ),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "envelope-envelopes" });
      setStep(3);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const complete = useMutation({
    mutationFn: () => api.budgetMethod.envelope.complete(),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "envelope-complete" });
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
          title="What's your monthly income?"
          subtitle="Your take-home pay — the pool your envelopes get funded from."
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
            Fund my envelopes →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 2) {
    const canSave = funded.length > 0;
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={2}
          totalSteps={TOTAL_STEPS}
          title="Fund your envelopes"
          subtitle="Whatever you don't spend stays in the envelope for next month — and overspending carries too."
          onBack={() => setStep(1)}
        />
        {/* Advisory funding readout — envelopes don't have to sum to income */}
        <View className="mx-6 mt-3 rounded-2xl p-3" style={{ backgroundColor: colors.muted }}>
          <Text
            className="font-sans text-sm font-bold"
            style={{ color: unfundedCents >= 0 ? colors.foreground : colors.warning }}
          >
            {unfundedCents >= 0
              ? `${formatCurrency(unfundedCents, { compact: true })} left unfunded — that's fine`
              : `${formatCurrency(Math.abs(unfundedCents), { compact: true })} funded beyond income`}
          </Text>
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
            {formatCurrency(fundedCents, { compact: true })} funded of{" "}
            {formatCurrency(incomeCents ?? 0, { compact: true })} income · bills and savings
            can live outside envelopes
          </Text>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {drafts.map((d, index) => (
            <View key={d.key} className="mb-2 flex-row items-center gap-2">
              <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                {d.name}
              </Text>
              <View style={{ width: 140 }}>
                <CurrencyInput
                  valueCents={d.cents}
                  onChangeCents={(cents) =>
                    setDrafts((prev) => prev.map((r, i) => (i === index ? { ...r, cents } : r)))
                  }
                  accessibilityLabel={`${d.name} monthly funding`}
                />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${d.name}`}
                onPress={() => setDrafts((prev) => prev.filter((_, i) => i !== index))}
                className="items-center justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
              >
                <Text className="font-sans text-base text-muted-foreground">✕</Text>
              </Pressable>
            </View>
          ))}
          <AddEnvelopeRow
            onAdd={(name) =>
              setDrafts((prev) => [
                ...prev,
                { key: `${name}-${Date.now()}`, name, color: "green", cents: null },
              ])
            }
          />
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveEnvelopes.isPending}
            disabled={!canSave}
            onPress={() => saveEnvelopes.mutate()}
          >
            {canSave ? "Lock it in →" : "Fund at least one envelope"}
          </Button>
        </View>
      </Screen>
    );
  }

  // Step 3 — review + complete
  return (
    <Screen>
      <FlowHeader
        step={3}
        totalSteps={TOTAL_STEPS}
        title="Review your envelopes"
        subtitle={`${formatCurrency(fundedCents, { compact: true })} across ${funded.length} envelopes each month. Leftovers roll forward; overspending does too.`}
        onBack={() => setStep(2)}
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
        {funded.map((d) => {
          const pct = fundedCents > 0 ? ((d.cents ?? 0) / fundedCents) * 100 : 0;
          return (
            <View key={d.key} className="mb-2">
              <View className="flex-row items-center justify-between">
                <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                  {d.name}
                </Text>
                <Text className="font-sans text-sm font-semibold text-foreground">
                  {formatCurrency(d.cents ?? 0, { compact: true })}/mo
                </Text>
              </View>
              <View className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                <View
                  className="h-full rounded-full"
                  style={{ width: `${Math.max(2, Math.min(100, pct))}%`, backgroundColor: methodColors.paceOk }}
                />
              </View>
            </View>
          );
        })}
      </ScrollView>
      <View className="px-6 pb-6">
        <Button size="lg" loading={complete.isPending} onPress={() => complete.mutate()}>
          Finish setup 🎉
        </Button>
      </View>
    </Screen>
  );
}

/** Inline "+ add envelope" row that expands to a name input. */
function AddEnvelopeRow({ onAdd }: { onAdd: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");

  if (!editing) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setEditing(true)}
        className="items-start justify-center active:opacity-70"
        style={{ minHeight: 36 }}
      >
        <Text className="font-sans text-sm font-semibold text-primary">＋ Add envelope</Text>
      </Pressable>
    );
  }
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-1">
        <Input
          value={name}
          autoFocus
          placeholder="Envelope name"
          onChangeText={setName}
          onSubmitEditing={() => {
            if (name.trim()) onAdd(name.trim());
            setName("");
            setEditing(false);
          }}
          accessibilityLabel="New envelope name"
        />
      </View>
      <Button
        variant="secondary"
        size="sm"
        onPress={() => {
          if (name.trim()) onAdd(name.trim());
          setName("");
          setEditing(false);
        }}
      >
        Add
      </Button>
    </View>
  );
}
